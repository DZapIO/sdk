import { ethers } from 'ethers';
import { encodeAbiParameters, maxUint256, parseAbiParameters, TypedDataDomain } from 'viem';
import { erc20PermitAbi } from '../../artifacts/ERC20Permit';
import { config } from '../../config';
import { Services } from '../../constants';
import { erc20Functions, erc20PermitFunctions } from '../../constants/erc20';
import { EIP2612_PERMIT_TYPEHASH } from '../../constants/permit';
import { DEFAULT_PERMIT_VERSION, SignatureExpiryInSecs } from '../../constants/permit2';
import { ContractVersion, DZapPermitMode, StatusCodes, TxnStatus } from '../../enums';
import { HexString, TokenPermitData } from '../../types';
import { EIP2612DefaultTypes } from '../../types/eip-2612';
import { DefaultPermit2612Params } from '../../types/permit';
import { generateDeadline } from '../date';
import { domainMatchesSeparator, resolveEip2612Domain } from './domain';
import { multicall } from '../multicall';
import { signTypedData } from '../signTypedData';

export const eip2612DisabledChains = config.getEip2612DisabledChains();

/**
 * Check if a token supports EIP-2612 permits by checking for required functions
 */
export const checkEIP2612PermitSupport = async ({
  address,
  chainId,
  rpcUrls,
  owner,
  permit,
}: {
  chainId: number;
  address: HexString;
  rpcUrls?: string[];
  owner: HexString; // Optional owner for fetching nonce
  permit?: TokenPermitData;
}): Promise<{
  supportsPermit: boolean;
  /** Why the token got no EIP-2612 permit, when the on-chain domain check is what ruled it out. */
  reason?: string;
  data?: {
    version: string;
    name: string;
    nonce: bigint;
    domain: TypedDataDomain;
  };
}> => {
  if (permit?.eip2612?.supported === false || eip2612DisabledChains.includes(chainId)) {
    return { supportsPermit: false };
  }
  const contracts = [
    {
      address: address as HexString,
      abi: erc20PermitAbi,
      functionName: erc20Functions.domainSeparator,
    },
    {
      address: address as HexString,
      abi: erc20PermitAbi,
      functionName: erc20Functions.nonces,
      args: [owner],
    },
    {
      address: address as HexString,
      abi: erc20PermitAbi,
      functionName: erc20Functions.version,
    },
    {
      address: address as HexString,
      abi: erc20PermitAbi,
      functionName: erc20Functions.name,
    },
    {
      address: address as HexString,
      abi: erc20PermitAbi,
      functionName: erc20PermitFunctions.PERMIT_TYPEHASH,
    },
  ];

  const multicallResult = await multicall({
    chainId,
    contracts,
    rpcUrls,
    allowFailure: true,
  });

  if (multicallResult.status !== TxnStatus.success) {
    return { supportsPermit: false };
  }

  const results = multicallResult.data as Array<{ status: string; result: unknown }>;
  const [domainSeparatorResult, nonceResult, versionResult, nameResult, permitTypeHashResult] = results;

  if (domainSeparatorResult.status !== TxnStatus.success || nonceResult.status !== TxnStatus.success || nameResult.status !== TxnStatus.success) {
    return { supportsPermit: false };
  }

  const name = nameResult.result as string;
  const nonce = nonceResult.result as bigint;
  const version = versionResult.status === TxnStatus.success ? (versionResult.result as string) : DEFAULT_PERMIT_VERSION;

  if (
    permitTypeHashResult.status === TxnStatus.success &&
    (permitTypeHashResult.result as string).toLowerCase() !== EIP2612_PERMIT_TYPEHASH.toLowerCase()
  ) {
    return { supportsPermit: false };
  }

  // Sign only over a domain that hashes to the token's on-chain DOMAIN_SEPARATOR. A domain from the token list is used when it
  // matches; otherwise the standard or salt layout that matches. The bare { name, version, chainId, verifyingContract } guess was
  // signed even for tokens that use another layout, and their permits then reverted on chain (Polygon USDT0: "USDT0: INVALID-PERMIT").
  const onChainSeparator = domainSeparatorResult.result as HexString;
  const supplied = permit?.eip2612?.domain;
  const domain =
    supplied && domainMatchesSeparator(supplied, onChainSeparator)
      ? supplied
      : resolveEip2612Domain({ name, version, chainId, address, domainSeparator: onChainSeparator });
  if (!domain) {
    const reason = `EIP-712 domain of ${address} on chain ${chainId} matches neither the standard nor the salt layout for name "${name}", version "${version}"`;
    console.debug(`EIP-2612 permit skipped: ${reason}`);
    return { supportsPermit: false, reason };
  }

  return {
    supportsPermit: true,
    data: {
      version,
      name,
      nonce,
      domain,
    },
  };
};

/**
 * Generate EIP-2612 permit signature
 */
export const getEIP2612PermitSignature = async (
  params: DefaultPermit2612Params,
): Promise<{ status: TxnStatus; code: StatusCodes; permitData?: HexString }> => {
  try {
    const { spender, account, token, signer, contractVersion, service, nonce, domain, deadline = generateDeadline(SignatureExpiryInSecs) } = params;

    const amount = token.amount ? BigInt(token.amount) : maxUint256;

    const message = {
      owner: account,
      spender,
      value: amount,
      nonce,
      deadline,
    };

    const types = EIP2612DefaultTypes;
    const signature = await signTypedData({
      signer,
      domain,
      message,
      types,
      account,
      primaryType: 'Permit',
    });

    const sig = ethers.utils.splitSignature(signature);

    const dZapPermitData =
      contractVersion === ContractVersion.v1 && service !== Services.zap
        ? ethers.utils.defaultAbiCoder.encode(
            ['address', 'address', 'uint256', 'uint256', 'uint8', 'bytes32', 'bytes32'],
            [account, spender, amount, deadline, sig.v, sig.r, sig.s],
          )
        : ethers.utils.defaultAbiCoder.encode(['uint256', 'uint8', 'bytes32', 'bytes32'], [deadline, sig.v, sig.r, sig.s]);

    const permitData = encodeAbiParameters(parseAbiParameters('uint8, bytes'), [DZapPermitMode.PERMIT, dZapPermitData as HexString]);

    return {
      status: TxnStatus.success,
      code: StatusCodes.Success,
      permitData,
    };
  } catch (error: any) {
    console.log('Error generating permit signature:', error);
    if (error?.cause?.code === StatusCodes.UserRejectedRequest || error?.code === StatusCodes.UserRejectedRequest) {
      return { status: TxnStatus.rejected, code: StatusCodes.UserRejectedRequest };
    }
    return { status: TxnStatus.error, code: StatusCodes.Error };
  }
};
