import { domainSeparator as hashEip712Domain, pad, toHex, TypedDataDomain } from 'viem';
import { HexString } from '../../types';

/**
 * True when `domain` hashes to the token's on-chain DOMAIN_SEPARATOR (viem derives the EIP712Domain field list the way wallets sign it).
 * A malformed domain (e.g. token-list metadata with a salt that is not bytes32) can't be hashed and counts as no match.
 */
export const domainMatchesSeparator = (domain: TypedDataDomain, domainSeparator: HexString): boolean => {
  try {
    return hashEip712Domain({ domain }).toLowerCase() === domainSeparator.toLowerCase();
  } catch {
    return false;
  }
};

/**
 * The EIP-712 domain an EIP-2612 token verifies permits against, found by matching its on-chain DOMAIN_SEPARATOR. A permit
 * signed over any other domain is rejected on chain (e.g. "USDT0: INVALID-PERMIT"), so a token whose separator matches neither
 * known layout gets undefined: callers should not offer it an EIP-2612 permit.
 */
export const resolveEip2612Domain = ({
  name,
  version,
  chainId,
  address,
  domainSeparator,
}: {
  name: string;
  version: string;
  chainId: number;
  address: HexString;
  domainSeparator: HexString;
}): TypedDataDomain | undefined => {
  const standard: TypedDataDomain = { name, version, chainId, verifyingContract: address };
  if (domainMatchesSeparator(standard, domainSeparator)) {
    return standard;
  }
  // Polygon PoS tokens (e.g. USDT0 at 0xc2132D05…) keep the meta-transaction domain: no chainId, the chain id as the salt.
  const salted: TypedDataDomain = { name, version, verifyingContract: address, salt: pad(toHex(chainId), { size: 32 }) };
  if (domainMatchesSeparator(salted, domainSeparator)) {
    return salted;
  }
  return undefined;
};
