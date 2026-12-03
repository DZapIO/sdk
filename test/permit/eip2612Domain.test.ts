import { pad, recoverTypedDataAddress, toHex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { EIP2612DefaultTypes } from '../../src/types/eip-2612';
import { domainMatchesSeparator, resolveEip2612Domain } from '../../src/utils/eip-2612/domain';

// On-chain DOMAIN_SEPARATOR values read from Polygon (chain 137).
const USDT0 = '0xc2132D05D31c914a87C6611C10748AEb04B58e8F' as const;
const USDT0_SEPARATOR = '0x7b43b7deae87806d0ace67d6c8e9e347fc85db8ad198e756e5c17d126fef9a05' as const;
const USDC = '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359' as const;
const USDC_SEPARATOR = '0xcaa2ce1a5703ccbe253a34eb3166df60a705c561b44b192061e28f2a985be2ca' as const;

describe('resolveEip2612Domain', () => {
  it('uses the chainId domain when the token separator is the standard one (Polygon USDC)', () => {
    expect(resolveEip2612Domain({ name: 'USD Coin', version: '2', chainId: 137, address: USDC, domainSeparator: USDC_SEPARATOR })).toEqual({
      name: 'USD Coin',
      version: '2',
      chainId: 137,
      verifyingContract: USDC,
    });
  });

  it('uses the salt domain for Polygon USDT0, whose separator has no chainId', () => {
    expect(resolveEip2612Domain({ name: 'USDT0', version: '1', chainId: 137, address: USDT0, domainSeparator: USDT0_SEPARATOR })).toEqual({
      name: 'USDT0',
      version: '1',
      verifyingContract: USDT0,
      salt: '0x0000000000000000000000000000000000000000000000000000000000000089',
    });
  });

  it('returns undefined when the separator matches neither layout (wrong name, version or chain)', () => {
    expect(resolveEip2612Domain({ name: 'USDT0', version: '2', chainId: 137, address: USDT0, domainSeparator: USDT0_SEPARATOR })).toBeUndefined();
    expect(resolveEip2612Domain({ name: 'USDT0', version: '1', chainId: 1, address: USDT0, domainSeparator: USDT0_SEPARATOR })).toBeUndefined();
  });

  it('a permit signed over the standard domain does not recover to the owner under the salt domain, so the chain rejects it', async () => {
    const account = privateKeyToAccount(generatePrivateKey());
    const message = {
      owner: account.address,
      spender: '0x000000000000000000000000000000000000dEaD',
      value: BigInt(1_000_000),
      nonce: BigInt(0),
      deadline: BigInt(4_000_000_000),
    } as const;
    const wrongDomain = { name: 'USDT0', version: '1', chainId: 137, verifyingContract: USDT0 } as const;
    const signature = await account.signTypedData({ domain: wrongDomain, types: EIP2612DefaultTypes, primaryType: 'Permit', message });
    const recover = (domain: Parameters<typeof recoverTypedDataAddress>[0]['domain']) =>
      recoverTypedDataAddress({ domain, types: EIP2612DefaultTypes, primaryType: 'Permit', message, signature });

    expect(await recover(wrongDomain)).toBe(account.address);
    const tokenDomain = resolveEip2612Domain({ name: 'USDT0', version: '1', chainId: 137, address: USDT0, domainSeparator: USDT0_SEPARATOR });
    expect(await recover(tokenDomain)).not.toBe(account.address);
  });
});

describe('domainMatchesSeparator', () => {
  it('accepts a supplied domain only when it hashes to the on-chain separator', () => {
    expect(
      domainMatchesSeparator({ name: 'USDT0', version: '1', verifyingContract: USDT0, salt: pad(toHex(137), { size: 32 }) }, USDT0_SEPARATOR),
    ).toBe(true);
    // The incident's domain: right name and version, but the chainId layout the token does not use.
    expect(domainMatchesSeparator({ name: 'USDT0', version: '1', chainId: 137, verifyingContract: USDT0 }, USDT0_SEPARATOR)).toBe(false);
    // A domain pointing at another token.
    expect(domainMatchesSeparator({ name: 'USD Coin', version: '2', chainId: 137, verifyingContract: USDC }, USDT0_SEPARATOR)).toBe(false);
    // Malformed metadata (salt not bytes32) counts as no match instead of throwing.
    expect(domainMatchesSeparator({ name: 'USDT0', version: '1', verifyingContract: USDT0, salt: '0x01' }, USDT0_SEPARATOR)).toBe(false);
  });
});
