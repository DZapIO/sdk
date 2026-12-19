import { hyperEvm, kinetiqElysium, viemChainsById } from '../../src/chains';

describe('viemChainsById', () => {
  it('resolves Kinetiq Elysium without shadowing other chains', () => {
    expect(viemChainsById[99901]).toBe(kinetiqElysium);
    expect(kinetiqElysium).toMatchObject({
      id: 99901,
      name: 'Elysium',
      blockTime: 100,
      nativeCurrency: { decimals: 18, name: 'HYPE', symbol: 'HYPE' },
      rpcUrls: { default: { http: ['https://rpc.elysium.kinetiq.xyz'] } },
      blockExplorers: { default: { name: 'Elysium Explorer', url: 'https://elysium.kinetiq.xyz', apiUrl: 'https://elysium.kinetiq.xyz/api' } },
      contracts: { multicall3: { address: '0xcA11bde05977b3631167028862bE2a173976CA11', blockCreated: 1343 } },
      sourceId: 999,
    });
    expect(viemChainsById[1338].name).toBe('Elysium Testnet');
    expect(viemChainsById[999]).toBe(hyperEvm);
  });
});
