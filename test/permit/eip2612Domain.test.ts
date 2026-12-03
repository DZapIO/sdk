import { recoverTypedDataAddress } from 'viem';
import { EIP2612DefaultTypes } from '../../src/types/eip-2612';
import { resolveEip2612Domain } from '../../src/utils/eip-2612/domain';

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

  it('the incident permit: signed over the standard domain, it is not the owner under the token domain, so the chain rejects it', async () => {
    const owner = '0x9cB7d539EA7F5EacE1aF055D15501231d76dcDF7';
    const message = {
      owner,
      spender: '0xCE2541ce645A1B232fF2fead53dcD9f369E86bA4',
      value: BigInt(863547),
      nonce: BigInt(7),
      deadline: BigInt(0x6b119abc),
    } as const;
    const signature =
      '0xae38e844c7935997ded0f721983638512703fce70687cd90d9f2190d6c1d45973c7ef01bccea1c7cc637360e4742ccfa6a93286a231c31f3df46171962f488931c' as const;
    const recover = (domain: Parameters<typeof recoverTypedDataAddress>[0]['domain']) =>
      recoverTypedDataAddress({ domain, types: EIP2612DefaultTypes, primaryType: 'Permit', message, signature });

    expect(await recover({ name: 'USDT0', version: '1', chainId: 137, verifyingContract: USDT0 })).toBe(owner);
    const tokenDomain = resolveEip2612Domain({ name: 'USDT0', version: '1', chainId: 137, address: USDT0, domainSeparator: USDT0_SEPARATOR });
    expect(await recover(tokenDomain)).not.toBe(owner);
  });
});
