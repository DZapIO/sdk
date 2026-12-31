import { WalletClient } from 'viem';
import { StatusCodes, TxnStatus } from '../../src/enums';
import { ZapTransactionStep } from '../../src/types/zap/step';
import ZapTxnStepsHandler from '../../src/zap/handlers/txnStepsHandler';

const account = '0x00000000000000000000000000000000000000AA';
const step = (action: 'approve' | 'execute', needsBigBlocks?: true) =>
  ({
    action,
    data: {
      type: 'evm',
      txnId: '0x',
      callData: '0x',
      callTo: account,
      value: '0',
      estimatedGas: '5862209',
      ...(needsBigBlocks && { needsBigBlocks }),
    },
  }) as ZapTransactionStep;

const answerRpc = (answer: object) =>
  jest.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const reply = ({ id }: { id: number }) => ({ jsonrpc: '2.0', id, ...answer });
    return Response.json(Array.isArray(body) ? body.map(reply) : reply(body));
  });

const run = async (steps: ZapTransactionStep[]) => {
  const sendTransaction = jest.fn().mockResolvedValue('0xhash');
  const signer = { account: { address: account }, getAddresses: async () => [account], sendTransaction } as unknown as WalletClient;
  const result = await ZapTxnStepsHandler.handle({ chainId: 999, steps, signer, rpcUrls: ['http://rpc.test'] });
  return { result, sendTransaction };
};

describe('zap that needs a HyperEVM big block', () => {
  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('sends nothing, not even the approval, when the account uses small blocks', async () => {
    answerRpc({ result: false });
    const { result, sendTransaction } = await run([step('approve'), step('execute', true)]);
    expect(result).toMatchObject({ status: TxnStatus.error, code: StatusCodes.BigBlocksRequired });
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it.each([
    ['the account uses big blocks', { result: true }],
    ['the RPC cannot tell', { error: { code: -32601, message: 'method not found' } }],
  ])('is sent when %s', async (_name, answer) => {
    answerRpc(answer);
    const { result } = await run([step('execute', true)]);
    expect(result).toMatchObject({ status: TxnStatus.success, txnHash: '0xhash' });
  });

  it('is not checked when the zap fits a small block', async () => {
    const rpc = answerRpc({ result: false });
    const { result } = await run([step('execute')]);
    expect(result.status).toBe(TxnStatus.success);
    expect(rpc).not.toHaveBeenCalled();
  });
});
