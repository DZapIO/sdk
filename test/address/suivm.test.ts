import axios from 'axios';
import { exclusiveChainIds } from '../../src/constants/chains';
import { ChainData } from '../../src/types';
import { AddressKind } from '../../src/types/address';
import { classifySuivmAddress } from '../../src/utils/address/suivm';

jest.mock('axios');

const post = axios.post as jest.Mock;
const ADDRESS = `0x${'ab'.repeat(32)}`;
const classify = (address = ADDRESS) => classifySuivmAddress({ address, chainId: exclusiveChainIds.sui, chainConfig: {} as ChainData });

describe('sui address classification', () => {
  beforeEach(() => {
    post.mockReset();
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('tells a package from a wallet', async () => {
    post.mockResolvedValueOnce({ status: 200, data: { data: { package: { address: ADDRESS } } } });
    expect((await classify())?.kind).toBe(AddressKind.CONTRACT);

    post.mockResolvedValueOnce({ status: 200, data: { data: { package: null } } });
    expect((await classify())?.kind).toBe(AddressKind.WALLET);
  });

  it.each([
    ['a query error', { data: null, errors: [{ message: 'boom' }] }],
    ['a partial answer', { data: { package: null }, errors: [{ message: 'boom' }] }],
    ['no data', { data: null }],
    ['data without the package', { data: {} }],
    ['a page instead of json', '<html></html>'],
  ])('gives no verdict on %s', async (_, data) => {
    post.mockResolvedValue({ status: 200, data });

    expect(await classify()).toBeNull();
  });

  it('gives no verdict when the server fails or does not answer in time', async () => {
    post.mockRejectedValue(new Error('timeout of 5000ms exceeded'));

    expect(await classify()).toBeNull();
    expect(post).toHaveBeenCalledWith(expect.any(String), expect.anything(), { timeout: 5_000 });
  });

  it('knows a malformed address and a coin type without asking the server', async () => {
    expect((await classify('0xzz'))?.kind).toBe(AddressKind.INVALID);
    expect((await classify('0x2::sui::SUI'))?.kind).toBe(AddressKind.TOKEN);
    expect(post).not.toHaveBeenCalled();
  });
});
