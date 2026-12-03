import { hashDomain, pad, toHex, TypedDataDomain } from 'viem';
import { HexString } from '../../types';

const standardDomainTypes = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
];

// Polygon PoS tokens (e.g. USDT0 at 0xc2132D05…) keep the meta-transaction domain: no chainId, the chain id as the salt.
const saltDomainTypes = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'verifyingContract', type: 'address' },
  { name: 'salt', type: 'bytes32' },
];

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
  const expected = domainSeparator.toLowerCase();
  const standard: TypedDataDomain = { name, version, chainId, verifyingContract: address };
  if (hashDomain({ domain: standard, types: { EIP712Domain: standardDomainTypes } }).toLowerCase() === expected) {
    return standard;
  }
  const salted: TypedDataDomain = { name, version, verifyingContract: address, salt: pad(toHex(chainId), { size: 32 }) };
  if (hashDomain({ domain: salted, types: { EIP712Domain: saltDomainTypes } }).toLowerCase() === expected) {
    return salted;
  }
  return undefined;
};
