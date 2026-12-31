import axios from 'axios';
import { suiNativeToken } from '../../src/constants/address';
import { exclusiveChainIds } from '../../src/constants/chains';
import { decodeSuivmTransaction } from '../../src/utils/decoder/suivm';
import { patchSwapAmountsFromTx } from '../../src/utils/decoder/swap';

jest.mock('axios');

const SENDER = `0x${'aa'.repeat(32)}`;
const SPONSOR = `0x${'bb'.repeat(32)}`;
const USDC = '0xdba34672e30cb065b1f93e3ab55318768fd6fef66c15942c9f7cb846e2f900e7::usdc::USDC';
// GraphQL reports coin types with a padded package address; token lists spell SUI short
const SUI_PADDED = `0x${'0'.repeat(63)}2::sui::SUI`;

// a swap of 5 USDC for 2 SUI whose gas of 1000 MIST is paid by gasSponsor
const serveSwap = (gasSponsor: string) => {
  const suiChangeOfSender = gasSponsor === SENDER ? BigInt(2_000_000_000) - BigInt(1_000) : BigInt(2_000_000_000);
  (axios.post as jest.Mock).mockResolvedValue({
    status: 200,
    data: {
      data: {
        transaction: {
          sender: { address: SENDER },
          gasInput: { gasSponsor: { address: gasSponsor } },
          effects: {
            gasEffects: { gasSummary: { computationCost: 1500, storageCost: 500, storageRebate: 1000 } },
            balanceChangesJson: [
              { amount: '-5000000', coinType: USDC, address: SENDER },
              { amount: suiChangeOfSender.toString(), coinType: SUI_PADDED, address: SENDER },
              ...(gasSponsor === SENDER ? [] : [{ amount: '-1000', coinType: SUI_PADDED, address: gasSponsor }]),
            ],
          },
        },
      },
    },
  });
};

const CETUS_PADDED = '0x06864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS';
// the token list drops the leading zero of this package address
const CETUS_LISTED = '0x6864a6f921804860930db6ddbe2e16acdf8504495ea7481637a1c8b9a8fe54b::cetus::CETUS';

const respond = (data: unknown) => ({ status: 200, data: { data } });

const transactionOf = (overrides: Record<string, unknown> = {}) => ({
  sender: { address: SENDER },
  gasInput: { gasSponsor: { address: SENDER } },
  effects: {
    gasEffects: { gasSummary: { computationCost: 1500, storageCost: 500, storageRebate: 1000 } },
    balanceChangesJson: [
      { amount: '-1001000', coinType: SUI_PADDED, address: SENDER },
      { amount: '777', coinType: CETUS_PADDED, address: SENDER },
    ],
  },
  ...overrides,
});

const quotedSwap = (fromToken: string, toToken: string) => ({
  dex: 'someDex',
  fromToken,
  fromAmount: BigInt(1),
  toToken,
  returnToAmount: BigInt(2),
});

const patchSui = (fromToken: string, toToken: string) =>
  patchSwapAmountsFromTx({ chainType: 'suivm', chainId: exclusiveChainIds.sui, txHash: 'digest', eventSwapInfo: quotedSwap(fromToken, toToken) });

describe('sui transaction decoding', () => {
  beforeEach(() => (axios.post as jest.Mock).mockReset());
  afterEach(() => jest.useRealTimers());

  it('leaves out the gas the sender paid', async () => {
    serveSwap(SENDER);

    const result = await decodeSuivmTransaction({ txHash: 'digest', chainId: exclusiveChainIds.sui, rpcUrls: ['https://sui.example'] });

    expect(result).toEqual({
      sent: [{ token: USDC, amount: BigInt(5_000_000) }],
      received: [{ token: suiNativeToken, amount: BigInt(2_000_000_000) }],
    });
  });

  it('does not take gas out of the sender when a sponsor paid it', async () => {
    serveSwap(SPONSOR);

    const result = await decodeSuivmTransaction({ txHash: 'digest', chainId: exclusiveChainIds.sui, rpcUrls: ['https://sui.example'] });

    expect(result).toEqual({
      sent: [{ token: USDC, amount: BigInt(5_000_000) }],
      received: [{ token: suiNativeToken, amount: BigInt(2_000_000_000) }],
    });
  });

  it('returns undefined when the query failed', async () => {
    (axios.post as jest.Mock).mockResolvedValue({ status: 200, data: { errors: [{ message: 'boom' }] } });

    const result = await decodeSuivmTransaction({ txHash: 'digest', chainId: exclusiveChainIds.sui, rpcUrls: [] });

    expect(result).toBeUndefined();
  });

  it.each([
    ['as the token list spells them', suiNativeToken, CETUS_LISTED],
    ['with padded addresses', SUI_PADDED, CETUS_PADDED],
    ['with capital letters in the address', suiNativeToken, '0x6864A6F921804860930DB6DDBE2E16ACDF8504495EA7481637A1C8B9A8FE54B::cetus::CETUS'],
  ])('reads both amounts of a swap whose tokens are given %s', async (_, fromToken, toToken) => {
    (axios.post as jest.Mock).mockResolvedValue(respond({ transaction: transactionOf() }));

    expect(await patchSui(fromToken, toToken)).toEqual({
      swapInfo: { dex: 'someDex', fromToken, fromAmount: BigInt(1_000_000), toToken, returnToAmount: BigInt(777) },
      isAmountPatched: true,
    });
  });

  it('waits for a transaction the server does not have yet', async () => {
    jest.useFakeTimers();
    (axios.post as jest.Mock)
      .mockResolvedValueOnce(respond({ transaction: null }))
      .mockResolvedValueOnce(respond({ transaction: null }))
      .mockResolvedValue(respond({ transaction: transactionOf() }));

    const result = patchSui(suiNativeToken, CETUS_LISTED);
    await jest.advanceTimersByTimeAsync(1_499);
    expect(axios.post).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);

    expect((await result).swapInfo).toMatchObject({ returnToAmount: BigInt(777) });
    expect(axios.post).toHaveBeenCalledTimes(3);
  });

  it('keeps the quote and says why when the transaction never shows up', async () => {
    jest.useFakeTimers();
    (axios.post as jest.Mock).mockResolvedValue(respond({ transaction: null }));

    const result = patchSui(suiNativeToken, CETUS_LISTED);
    // the widget gives up on the whole lookup after ten seconds
    await jest.advanceTimersByTimeAsync(9_000);

    expect(await result).toEqual({
      swapInfo: quotedSwap(suiNativeToken, CETUS_LISTED),
      isAmountPatched: false,
      amountPatchError: 'transaction digest not found after 5 attempts',
    });
  });

  it('keeps the quote when the server fails or does not answer in time', async () => {
    (axios.post as jest.Mock).mockRejectedValue(new Error('timeout of 5000ms exceeded'));

    expect(await patchSui(suiNativeToken, CETUS_LISTED)).toEqual({
      swapInfo: quotedSwap(suiNativeToken, CETUS_LISTED),
      isAmountPatched: false,
      amountPatchError: 'timeout of 5000ms exceeded',
    });
    expect(axios.post).toHaveBeenCalledWith(expect.any(String), expect.anything(), { timeout: 5_000 });
  });

  it.each([
    ['who sent it', { sender: null }],
    ['who paid the gas', { gasInput: null }],
    ['what the gas cost', { effects: { ...transactionOf().effects, gasEffects: null } }],
    [
      'whose balance changed',
      {
        effects: {
          ...transactionOf().effects,
          balanceChangesJson: [
            { amount: '777', coinType: CETUS_PADDED, address: null },
            { amount: '-1001000', coinType: SUI_PADDED, address: SENDER },
          ],
        },
      },
    ],
    [
      'which coin moved',
      {
        effects: {
          ...transactionOf().effects,
          balanceChangesJson: [
            { amount: '777', coinType: null, address: SENDER },
            { amount: '-1001000', coinType: SUI_PADDED, address: SENDER },
          ],
        },
      },
    ],
  ])('gives no amounts when the answer leaves out %s', async (_, overrides) => {
    (axios.post as jest.Mock).mockResolvedValue(respond({ transaction: transactionOf(overrides) }));

    expect(await patchSui(suiNativeToken, CETUS_LISTED)).toMatchObject({
      swapInfo: quotedSwap(suiNativeToken, CETUS_LISTED),
      isAmountPatched: false,
    });
  });

  it('gives no amounts for a failed transaction, which only paid gas', async () => {
    const effects = { ...transactionOf().effects, balanceChangesJson: [{ amount: '-1000', coinType: SUI_PADDED, address: SENDER }] };
    (axios.post as jest.Mock).mockResolvedValue(respond({ transaction: transactionOf({ effects }) }));

    expect(await patchSui(suiNativeToken, CETUS_LISTED)).toMatchObject({ isAmountPatched: false });
  });

  it('matches a coin whose type has another coin in it', async () => {
    const effects = {
      ...transactionOf().effects,
      balanceChangesJson: [{ amount: '5', coinType: `0x${'0'.repeat(63)}c::lp::LP<${SUI_PADDED}, ${CETUS_PADDED}>`, address: SENDER }],
    };
    (axios.post as jest.Mock).mockResolvedValue(respond({ transaction: transactionOf({ effects }) }));

    expect((await patchSui(USDC, `0xc::lp::LP<${suiNativeToken}, ${CETUS_LISTED}>`)).swapInfo).toMatchObject({ returnToAmount: BigInt(5) });
  });

  it('leaves a module name that looks like an address as it is', async () => {
    const packageAddress = `0x${'0'.repeat(63)}a`;
    const effects = {
      ...transactionOf().effects,
      balanceChangesJson: [
        { amount: '5', coinType: `${packageAddress}::m0x2::COIN`, address: SENDER },
        { amount: '7', coinType: `${packageAddress}::m0x02::COIN`, address: SENDER },
      ],
    };
    (axios.post as jest.Mock).mockResolvedValue(respond({ transaction: transactionOf({ effects }) }));

    expect((await patchSui(USDC, '0xa::m0x2::COIN')).swapInfo).toMatchObject({ returnToAmount: BigInt(5) });
  });

  it('keeps the quote of a token that one swap received and another spent, as only the net amount is known', async () => {
    // the first swap received 5 SUI and the second spent 2 of them
    const effects = {
      ...transactionOf().effects,
      balanceChangesJson: [
        { amount: '-10', coinType: USDC, address: SENDER },
        { amount: '2999999000', coinType: SUI_PADDED, address: SENDER },
        { amount: '777', coinType: CETUS_PADDED, address: SENDER },
      ],
    };
    (axios.post as jest.Mock).mockResolvedValue(respond({ transaction: transactionOf({ effects }) }));
    const eventSwapInfo = [quotedSwap(USDC, suiNativeToken), quotedSwap(suiNativeToken, CETUS_LISTED)];

    const { swapInfo } = await patchSwapAmountsFromTx({ chainType: 'suivm', chainId: exclusiveChainIds.sui, txHash: 'digest', eventSwapInfo });

    expect(swapInfo).toEqual([
      { ...eventSwapInfo[0], fromAmount: BigInt(10) },
      { ...eventSwapInfo[1], returnToAmount: BigInt(777) },
    ]);
  });

  it('gives no received amount to swaps that share the received token', async () => {
    (axios.post as jest.Mock).mockResolvedValue(respond({ transaction: transactionOf() }));
    const eventSwapInfo = [quotedSwap(suiNativeToken, CETUS_LISTED), quotedSwap(USDC, CETUS_PADDED)];

    const { swapInfo } = await patchSwapAmountsFromTx({ chainType: 'suivm', chainId: exclusiveChainIds.sui, txHash: 'digest', eventSwapInfo });

    expect(swapInfo).toEqual([{ ...eventSwapInfo[0], fromAmount: BigInt(1_000_000) }, eventSwapInfo[1]]);
  });
});
