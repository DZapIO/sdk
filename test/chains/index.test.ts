import { kinetiqElysium } from 'viem/chains';
import * as chains from '../../src/chains';

describe('viemChainsById', () => {
  it('resolves Kinetiq Elysium from viem without shadowing other chains', () => {
    expect(chains).not.toHaveProperty('kinetiqElysium');
    expect(chains.viemChainsById[99901]?.id).toBe(99901);
    expect(chains.viemChainsById[99901]).toBe(kinetiqElysium);
    expect(chains.viemChainsById[1338].name).toBe('Elysium Testnet');
    expect(chains.viemChainsById[999]).toBe(chains.hyperEvm);
  });
});
