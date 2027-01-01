import { once } from 'node:events';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { createWalletClient, custom } from 'viem';
import { arbitrum } from 'viem/chains';
import type DZapClientType from '../src/dZapClient';
import type { HexString, TradeBuildTxnRequest } from '../src/types';
import type { ZapBuildTxnRequest, ZapBundleRequest } from '../src/types/zap';

const ACCOUNT: HexString = '0x99BCEBf44433E901597D9fCb16E799a4847519f6';
const ROUTER: HexString = '0xF708e11A7C94abdE8f6217B13e6fE39C8b9cC0a6';
const TOKEN: HexString = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';

type Answer = { status: number; body: unknown };

const chains = [{ chainId: arbitrum.id, isEnabled: true, contracts: { router: ROUTER } }];

const tradeRequest: TradeBuildTxnRequest = {
  fromChain: arbitrum.id,
  sender: ACCOUNT,
  refundee: ACCOUNT,
  gasless: false,
  data: [
    {
      amount: '374980',
      srcToken: TOKEN,
      srcDecimals: 6,
      destToken: '0x4200000000000000000000000000000000000006',
      destDecimals: 18,
      protocol: 'relayLink',
      slippage: 1,
      recipient: ACCOUNT,
      toChain: 8453,
    },
  ],
};

const zapRequest: ZapBuildTxnRequest = {
  srcChainId: arbitrum.id,
  destChainId: arbitrum.id,
  account: ACCOUNT,
  srcToken: TOKEN,
  destToken: ROUTER,
  amount: '1000000',
  recipient: ACCOUNT,
  refundee: ACCOUNT,
  slippage: 1,
};

const zapBundleRequest: ZapBundleRequest = {
  actions: [{ action: 'swap', srcToken: { address: TOKEN, amount: '1000000' }, srcChainId: arbitrum.id, destToken: ROUTER }],
  account: ACCOUNT,
  recipient: ACCOUNT,
  refundee: ACCOUNT,
  slippage: 1,
};

const zapSteps = [
  {
    action: 'execute' as const,
    data: { type: 'evm' as const, txnId: '0x01' as const, callData: '0x' as const, callTo: ROUTER, value: '0', estimatedGas: '0' },
  },
];

const allowanceMissing = {
  errorCode: 'INSUFFICIENT_ALLOWANCE',
  kind: 'TXN_WILL_FAIL',
  action: 'INCREASE_ALLOWANCE',
  retryable: false,
  requestId: '7d8f4a1e-0f57-4b43-9a53-0f2b8f7f9c11',
};

const providerDown = {
  errorCode: 'UPSTREAM_FAILED',
  kind: 'UPSTREAM',
  retryable: true,
  retryAfter: 7,
  requestId: 'b2a7e1c0-52e2-4c55-8d0e-1c2f1f7f0a42',
};

const answers: Record<string, Answer> = {};
let droppedPath: string | undefined;
let server: Server;
let client: DZapClientType;
let getServiceErrorFields: typeof import('../src').getServiceErrorFields;
let permitHandler: typeof import('../src/transactionHandlers/permit').default;

const signer = createWalletClient({
  account: ACCOUNT,
  chain: arbitrum,
  transport: custom(
    {
      request: async ({ method }: { method: string }) => {
        if (method === 'eth_chainId') return '0xa4b1';
        throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
      },
    },
    { retryCount: 0 },
  ),
});

const trade = () => client.trade({ request: tradeRequest, signer });
const tradeGasless = () => client.tradeGasless({ request: tradeRequest, signer });
const zap = () => client.zap({ request: zapRequest, signer });
const zapBundle = () => client.zap({ request: zapBundleRequest, signer });

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    if (req.url === droppedPath) {
      req.socket.destroy();
      return;
    }
    const answer = answers[req.url ?? ''] ?? { status: 404, body: { message: `no answer for ${req.url}` } };
    res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(answer.body));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  process.env.REACT_APP_BASE_API_URL = `http://127.0.0.1:${port}/trade`;
  process.env.REACT_APP_ZAP_API_URL = `http://127.0.0.1:${port}/zap`;
  const { DZapClient, getServiceErrorFields: readFields } = await import('../src');
  getServiceErrorFields = readFields;
  permitHandler = (await import('../src/transactionHandlers/permit')).default;
  client = DZapClient.getInstance();
});

beforeEach(() => {
  droppedPath = undefined;
  Object.keys(answers).forEach((path) => delete answers[path]);
  answers['/trade/v1/chains'] = { status: 200, body: chains };
  jest.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe('trade()', () => {
  const failBuildWith = (status: number, body: unknown) => {
    answers['/trade/v1/buildTx'] = { status, body };
  };

  it('returns the service fields of a build that would fail on chain', async () => {
    failBuildWith(417, { status: 'error', code: -2100, message: 'Token approval missing', ...allowanceMissing });

    expect(await trade()).toStrictEqual({
      status: 'error',
      errorMsg: 'Simulation Failed',
      error: 'Token approval missing',
      code: -2100,
      ...allowanceMissing,
    });
  });

  it('returns the service fields of any other refusal, with the wait before a retry', async () => {
    const body = { status: 'error', statusCode: 503, message: 'Upstream service request failed', ...providerDown };
    failBuildWith(503, body);

    expect(await trade()).toStrictEqual({
      status: 'error',
      errorMsg: 'Params Failed: "Upstream service request failed"',
      error: body,
      code: 503,
      ...providerDown,
    });
  });

  it('passes on codes and actions this SDK version does not know', async () => {
    failBuildWith(503, { message: 'x', errorCode: 'A_FUTURE_CODE', kind: 'A_FUTURE_KIND', action: 'A_FUTURE_ACTION', retryable: true });

    expect(await trade()).toMatchObject({ errorCode: 'A_FUTURE_CODE', kind: 'A_FUTURE_KIND', action: 'A_FUTURE_ACTION', retryable: true });
  });

  it('keeps the answer to a simulation failure without the fields', async () => {
    failBuildWith(417, { status: 'error', code: -1001, message: 'Slippage', action: 'INCREASE_SLIPPAGE' });

    expect(await trade()).toStrictEqual({
      status: 'error',
      errorMsg: 'Simulation Failed',
      error: 'Slippage',
      code: -1001,
      action: 'INCREASE_SLIPPAGE',
    });
  });

  it('keeps the answer to any other refusal without the fields', async () => {
    failBuildWith(400, { statusCode: 400, message: 'Invalid chainId' });

    expect(await trade()).toStrictEqual({
      status: 'error',
      errorMsg: 'Params Failed: "Invalid chainId"',
      error: { statusCode: 400, message: 'Invalid chainId' },
      code: 400,
    });
  });

  it.each([
    ['a page from the proxy', '<html>Bad gateway</html>'],
    ['null', null],
    ['a list', [allowanceMissing]],
  ])('returns no service fields when the body is %s', async (_name, body) => {
    failBuildWith(502, body);

    expect(await trade()).toStrictEqual({ status: 'error', errorMsg: 'Params Failed: undefined', error: expect.anything(), code: 502 });
  });

  it('returns a simulation failure when its body is null', async () => {
    failBuildWith(417, null);

    expect(await trade()).toStrictEqual({ status: 'error', errorMsg: 'Simulation Failed', error: undefined, code: undefined });
  });

  it('keeps the answer to a request that got no reply', async () => {
    droppedPath = '/trade/v1/buildTx';

    expect(await trade()).toStrictEqual({
      status: 'error',
      errorMsg: 'Params Failed: undefined',
      error: expect.objectContaining({ isAxiosError: true }),
      code: 500,
    });
  });

  it('leaves out a field of the wrong type and keeps the others', async () => {
    const body = { message: 'x', errorCode: 42, kind: null, action: {}, retryable: 'false', retryAfter: '7', requestId: 'an-id' };
    failBuildWith(500, body);

    expect(await trade()).toStrictEqual({ status: 'error', errorMsg: 'Params Failed: "x"', error: body, code: 500, requestId: 'an-id' });
  });

  it('leaves out a request ID of the wrong type', async () => {
    const body = { message: 'x', requestId: 5 };
    failBuildWith(500, body);

    expect(await trade()).toStrictEqual({ status: 'error', errorMsg: 'Params Failed: "x"', error: body, code: 500 });
  });
});

describe('tradeGasless()', () => {
  it('returns the service fields of a failed build', async () => {
    answers['/trade/v1/buildTx'] = { status: 417, body: { code: -2100, message: 'Token approval missing', ...allowanceMissing } };

    expect(await tradeGasless()).toStrictEqual({
      status: 'error',
      errorMsg: 'Simulation Failed',
      error: 'Token approval missing',
      code: -2100,
      ...allowanceMissing,
    });
  });

  it('returns the service fields of a failed send', async () => {
    const codeFields = { errorCode: 'BROADCAST_UNCONFIRMED', kind: 'UPSTREAM', retryable: false };
    const body = {
      statusCode: 417,
      status: 'error',
      message: 'The transaction may already have been sent',
      error: { code: -1001, message: 'The transaction may already have been sent', action: 'CONTACT_SUPPORT', ...codeFields },
      requestId: 'an-id',
      ...codeFields,
    };
    answers['/trade/v1/buildTx'] = { status: 200, body: { txId: '0x01', transaction: {} } };
    answers['/trade/v1/gasless/executeTx'] = { status: 417, body };
    jest.spyOn(permitHandler, 'signGaslessUserIntent').mockResolvedValue({
      status: 'success',
      code: 200,
      data: { type: 'PermitBatchWitnessTransferFrom', batchPermitData: '0x' },
    } as Awaited<ReturnType<typeof permitHandler.signGaslessUserIntent>>);

    expect(await tradeGasless()).toStrictEqual({
      status: 'error',
      errorMsg: 'Simulation Failed',
      error: 'The transaction may already have been sent',
      code: undefined,
      action: 'CONTACT_SUPPORT',
      requestId: 'an-id',
      ...codeFields,
    });
  });
});

describe('zap()', () => {
  it.each([
    ['a build', '/zap/v1/buildTx', zap],
    ['a bundle build', '/zap/v1/bundle/buildTx', zapBundle],
  ])('returns the service fields of %s that would fail on chain', async (_name, path, run) => {
    answers[path] = { status: 417, body: { status: 'error', message: 'Token approval missing', ...allowanceMissing } };

    expect(await run()).toStrictEqual({
      status: 'error',
      errorMsg: 'Request failed with status code 417',
      error: expect.objectContaining({ isAxiosError: true }),
      code: -500,
      ...allowanceMissing,
    });
  });

  it('keeps the answer to a refusal without the fields', async () => {
    answers['/zap/v1/buildTx'] = { status: 500, body: { status: 'error', message: 'Something went wrong' } };

    expect(await zap()).toStrictEqual({
      status: 'error',
      errorMsg: 'Request failed with status code 500',
      error: expect.objectContaining({ isAxiosError: true }),
      code: -500,
    });
  });

  it('adds no service fields when the wallet refuses', async () => {
    expect(await client.zap({ request: zapRequest, steps: zapSteps, signer })).toStrictEqual({
      status: 'rejected',
      errorMsg: 'Rejected by User',
      error: expect.any(Error),
      code: 4001,
    });
  });
});

describe('getServiceErrorFields()', () => {
  it('reads the fields from the error of a method that throws', async () => {
    answers['/trade/v1/buildTx'] = { status: 417, body: { code: -2100, message: 'Token approval missing', ...allowanceMissing } };
    const error = await client.buildTradeTxn(tradeRequest).catch((thrown: unknown) => thrown);

    expect(getServiceErrorFields(error)).toStrictEqual(allowanceMissing);
  });

  it('prefers a field of the answer over the same field of its nested error', async () => {
    answers['/trade/v1/buildTx'] = { status: 400, body: { requestId: 'outer', error: { requestId: 'inner', action: 'RE_SIGN' } } };
    const error = await client.buildTradeTxn(tradeRequest).catch((thrown: unknown) => thrown);

    expect(getServiceErrorFields(error)).toStrictEqual({ requestId: 'outer', action: 'RE_SIGN' });
  });

  it('returns nothing for an error that is not an answer of the service', () => {
    expect(getServiceErrorFields(Object.assign(new Error('x'), { response: { data: allowanceMissing } }))).toStrictEqual({});
    expect(getServiceErrorFields(undefined)).toStrictEqual({});
  });
});
