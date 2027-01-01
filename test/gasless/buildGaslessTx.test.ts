import { AxiosError, AxiosHeaders, AxiosResponse } from 'axios';
import { WalletClient } from 'viem';
import { executeGaslessTxnData, fetchTradeBuildTxnData } from '../../src/api';
import { PermitTypes } from '../../src/constants/permit';
import { GaslessTxType } from '../../src/constants';
import { StatusCodes, TxnStatus } from '../../src/enums';
import PermitTxnHandler from '../../src/transactionHandlers/permit';
import TradeTxnHandler from '../../src/transactionHandlers/trade';
import { GaslessPermitType, GaslessTradeBuildTxnResponse, TradeBuildTxnRequest } from '../../src/types';

jest.mock('../../src/api', () => ({
  executeGaslessTxnData: jest.fn(),
  fetchTradeBuildTxnData: jest.fn(),
}));

const mockedExecute = jest.mocked(executeGaslessTxnData);
const mockedFetchBuild = jest.mocked(fetchTradeBuildTxnData);

const SENDER = '0x4ab9F97585B0161f1aDa8484B209C44be54dad73';
const SPENDER = '0x89c6340B1a1f4b25D36cd8B063D49045caF3f818';
const TOKEN = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
const TX_ID = '0x1111111111111111111111111111111111111111111111111111111111111111';

const buildRequest = (hasPermit2ApprovalForAllTokens: boolean): TradeBuildTxnRequest => ({
  fromChain: 42161,
  sender: SENDER,
  refundee: SENDER,
  gasless: true,
  hasPermit2ApprovalForAllTokens,
  data: [
    {
      amount: '1000000',
      srcToken: TOKEN,
      destToken: TOKEN,
      toChain: 8453,
      protocol: 'across',
      recipient: SENDER,
      slippage: 1,
    },
  ],
});

const buildTxnData = (permitType?: GaslessPermitType): GaslessTradeBuildTxnResponse => ({
  status: 'success',
  txId: TX_ID,
  transaction: {
    executorFeesHash: TX_ID,
    adapterDataHash: TX_ID,
    txType: GaslessTxType.bridge,
    value: '0',
    ...(permitType ? { permitType } : {}),
  },
  quotes: {},
  gasless: true,
  onlySwapData: false,
});

const axiosErrorWith = (status: number, data: unknown): AxiosError => {
  const response: AxiosResponse = { status, statusText: '', data, headers: {}, config: { headers: new AxiosHeaders() } };
  return new AxiosError('Request failed', AxiosError.ERR_BAD_REQUEST, response.config, undefined, response);
};

const runGasless = (hasPermit2ApprovalForAllTokens: boolean, txnData: GaslessTradeBuildTxnResponse) =>
  TradeTxnHandler.buildGaslessTxAndSignPermit({
    request: buildRequest(hasPermit2ApprovalForAllTokens),
    signer: {} as WalletClient,
    rpcUrls: [],
    spender: SPENDER,
    txnData,
  });

describe('TradeTxnHandler.buildGaslessTxAndSignPermit', () => {
  let signSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
    signSpy = jest.spyOn(PermitTxnHandler, 'signGaslessUserIntent').mockResolvedValue({
      status: TxnStatus.success,
      code: StatusCodes.Success,
      data: { type: PermitTypes.PermitBatchWitnessTransferFrom, batchPermitData: '0xabcd' },
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockedExecute.mockReset();
    mockedFetchBuild.mockReset();
  });

  describe('permit type to sign', () => {
    it('signs the permit type the backend asks for, even when Permit2 approval exists for all tokens', async () => {
      mockedExecute.mockResolvedValue({ status: TxnStatus.success, txnHash: TX_ID });

      await runGasless(true, buildTxnData(PermitTypes.EIP2612Permit));

      expect(signSpy).toHaveBeenCalledWith(expect.objectContaining({ permitType: PermitTypes.EIP2612Permit }));
    });

    it('signs a batch Permit2 witness when the backend names no permit type and Permit2 approval exists', async () => {
      mockedExecute.mockResolvedValue({ status: TxnStatus.success, txnHash: TX_ID });

      await runGasless(true, buildTxnData());

      expect(signSpy).toHaveBeenCalledWith(expect.objectContaining({ permitType: PermitTypes.PermitBatchWitnessTransferFrom }));
    });

    it('signs an EIP-2612 permit when the backend names no permit type and Permit2 approval is missing', async () => {
      mockedExecute.mockResolvedValue({ status: TxnStatus.success, txnHash: TX_ID });

      await runGasless(false, buildTxnData());

      expect(signSpy).toHaveBeenCalledWith(expect.objectContaining({ permitType: PermitTypes.EIP2612Permit }));
    });
  });

  describe('payload sent to executeTx', () => {
    const PERMIT_DATA = '0x1234';
    const SIGNATURE = '0x5678';

    const runWithCallback = async (permitType: GaslessPermitType) => {
      const txnStatusCallback = jest.fn();
      const request = buildRequest(false);
      request.data[0].permitData = PERMIT_DATA;
      mockedExecute.mockResolvedValue({ status: TxnStatus.success, txnHash: TX_ID });
      const result = await TradeTxnHandler.buildGaslessTxAndSignPermit({
        request,
        signer: {} as WalletClient,
        rpcUrls: [],
        spender: SPENDER,
        txnData: buildTxnData(permitType),
        txnStatusCallback,
      });
      return { result, txnStatusCallback };
    };

    it('sends the token permits and the signed intent for an EIP-2612 permit', async () => {
      signSpy.mockResolvedValue({
        status: TxnStatus.success,
        code: StatusCodes.Success,
        data: { type: PermitTypes.EIP2612Permit, signature: SIGNATURE, nonce: BigInt(7), deadline: BigInt(1900000000) },
      });

      const { result, txnStatusCallback } = await runWithCallback(PermitTypes.EIP2612Permit);

      expect(mockedExecute).toHaveBeenCalledWith({
        chainId: 42161,
        txId: TX_ID,
        permit: {
          permitData: [{ token: TOKEN, amount: '1000000', permit: PERMIT_DATA }],
          gaslessIntentNonce: '7',
          gaslessIntentSignature: SIGNATURE,
          gaslessIntentDeadline: '1900000000',
        },
      });
      expect(result).toEqual({ status: TxnStatus.success, code: StatusCodes.Success, txnHash: TX_ID });
      expect(txnStatusCallback).toHaveBeenCalledWith(TxnStatus.waitingForExecution);
    });

    it('sends only the batch permit for a batch Permit2 witness', async () => {
      const { result } = await runWithCallback(PermitTypes.PermitBatchWitnessTransferFrom);

      expect(mockedExecute).toHaveBeenCalledWith({ chainId: 42161, txId: TX_ID, permit: { batchPermitData: '0xabcd' } });
      expect(result).toEqual({ status: TxnStatus.success, code: StatusCodes.Success, txnHash: TX_ID });
    });
  });

  it('builds a gasless transaction first when none is given', async () => {
    mockedFetchBuild.mockResolvedValue(buildTxnData());
    mockedExecute.mockResolvedValue({ status: TxnStatus.success, txnHash: TX_ID });
    const request = { ...buildRequest(true), gasless: false };

    const result = await TradeTxnHandler.buildGaslessTxAndSignPermit({ request, signer: {} as WalletClient, rpcUrls: [], spender: SPENDER });

    expect(mockedFetchBuild).toHaveBeenCalledWith({ ...request, gasless: true });
    expect(result).toEqual({ status: TxnStatus.success, code: StatusCodes.Success, txnHash: TX_ID });
  });

  describe('executeTx failures', () => {
    const details = { expected: 'EIP2612Permit', received: 'PermitBatchWitnessTransferFrom' };

    it('returns RE_SIGN, the details and the HTTP status when executeTx rejects a permit-type mismatch with 400', async () => {
      const body = {
        message: 'Signed permit type does not match',
        status: 'error',
        error: { code: -3201, action: 'RE_SIGN', message: 'Signed permit type does not match', hint: 'Sign again', details },
      };
      mockedExecute.mockRejectedValue(axiosErrorWith(400, body));

      const result = await runGasless(true, buildTxnData(PermitTypes.EIP2612Permit));

      expect(result).toEqual({
        status: TxnStatus.error,
        errorMsg: 'Signed permit type does not match',
        error: body,
        code: 400,
        action: 'RE_SIGN',
        details,
      });
    });

    it('reads the action and details from the top level of a 400 body sent by older backends', async () => {
      const body = { status: 'error', code: -3201, action: 'RE_SIGN', message: 'Sign again', details };
      mockedExecute.mockRejectedValue(axiosErrorWith(400, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Sign again', error: body, code: 400, action: 'RE_SIGN', details });
    });

    it('leaves out an action this SDK version does not know and keeps the raw body of the 400', async () => {
      const body = { status: 'error', error: { code: -3999, action: 'NEW_ACTION', message: 'Rejected' } };
      mockedExecute.mockRejectedValue(axiosErrorWith(400, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Rejected', error: body, code: 400 });
    });

    it('returns RETRY with the HTTP status when executeTx answers 404 for a missing or expired transaction', async () => {
      const message = 'Gasless transaction data not found or expired';
      const body = { message, status: 'error', error: { code: -3202, action: 'RETRY', message, hint: 'Build the transaction again' } };
      mockedExecute.mockRejectedValue(axiosErrorWith(404, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: message, error: body, code: 404, action: 'RETRY' });
    });

    it('returns the HTTP status of an order that failed its gas check, so the app can offer a retry', async () => {
      const message = 'Token transfer failed';
      const body = { message, status: 'error', error: { code: -2002, action: 'TRY_ANOTHER_ROUTE', message } };
      mockedExecute.mockRejectedValue(axiosErrorWith(400, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: message, error: body, code: 400, action: 'TRY_ANOTHER_ROUTE' });
    });

    it('prefers the nested error over the top level of the body', async () => {
      const body = { message: 'Outer', code: -1, action: 'RETRY', error: { code: -3210, action: 'CONTACT_SUPPORT', message: 'Inner' } };
      mockedExecute.mockRejectedValue(axiosErrorWith(417, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Simulation Failed', error: 'Inner', code: -3210, action: 'CONTACT_SUPPORT' });
    });

    it.each([
      ['has no code', { message: 'Execution reverted' }, 'Execution reverted'],
      ['is null', null, undefined],
      ['has a message and a code of the wrong type', { message: ['x'], code: '-3010' }, undefined],
    ])('uses the HTTP status as the code of a 417 whose body %s', async (_name, body, error) => {
      mockedExecute.mockRejectedValue(axiosErrorWith(417, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Simulation Failed', error, code: 417 });
    });

    it('reports an error when executeTx answers 200 with a status that is not success', async () => {
      mockedExecute.mockResolvedValue({ status: TxnStatus.error, txnHash: TX_ID });

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({
        status: TxnStatus.error,
        errorMsg: 'Failed to execute gasless transaction',
        error: expect.any(Error),
        code: StatusCodes.ContractExecutionError,
      });
    });

    it('keeps the HTTP status and raw body for a 404 that carries no structured error', async () => {
      const body = { message: 'Cannot POST /v1/gasless/executeTx', statusCode: 404 };
      mockedExecute.mockRejectedValue(axiosErrorWith(404, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({
        status: TxnStatus.error,
        errorMsg: 'Params Failed: "Cannot POST /v1/gasless/executeTx"',
        error: body,
        code: 404,
      });
    });

    it('returns the nested code, action and details when executeTx fails simulation with 417', async () => {
      const simulationDetails = { recommendedSlippage: '2', receivedAmount: '90', expectedAmount: '100' };
      mockedExecute.mockRejectedValue(
        axiosErrorWith(417, {
          message: 'Slippage too low',
          status: 'error',
          error: { code: -3010, action: 'INCREASE_SLIPPAGE', message: 'Slippage too low', details: simulationDetails },
        }),
      );

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({
        status: TxnStatus.error,
        errorMsg: 'Simulation Failed',
        error: 'Slippage too low',
        code: -3010,
        action: 'INCREASE_SLIPPAGE',
        details: simulationDetails,
      });
    });

    it('still reads code and action from the top level of a 417 body sent by older backends', async () => {
      mockedExecute.mockRejectedValue(
        axiosErrorWith(417, { status: 'error', code: -3010, action: 'TRY_ANOTHER_ROUTE', message: 'Execution reverted' }),
      );

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({
        status: TxnStatus.error,
        errorMsg: 'Simulation Failed',
        error: 'Execution reverted',
        code: -3010,
        action: 'TRY_ANOTHER_ROUTE',
      });
    });

    it('keeps the HTTP status and raw body for a 400 that carries no structured error', async () => {
      const body = { message: 'txId is required', status: 'error' };
      mockedExecute.mockRejectedValue(axiosErrorWith(400, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({
        status: TxnStatus.error,
        errorMsg: 'Params Failed: "txId is required"',
        error: body,
        code: 400,
      });
    });
  });

  describe('executeTx failures outside the structured statuses', () => {
    it('keeps the raw validation messages in errorMsg for a 400 whose message is a list', async () => {
      const body = { message: ['amount must be positive', 'txId is required'], code: 400 };
      mockedExecute.mockRejectedValue(axiosErrorWith(400, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({
        status: TxnStatus.error,
        errorMsg: 'Params Failed: ["amount must be positive","txId is required"]',
        error: body,
        code: 400,
      });
    });

    it('returns Request Rejected for a structured 400 that carries no message', async () => {
      const body = { status: 'error', error: { code: -3201, action: 'RE_SIGN' } };
      mockedExecute.mockRejectedValue(axiosErrorWith(400, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Request Rejected', error: body, code: 400, action: 'RE_SIGN' });
    });

    it('keeps the HTTP status and raw body for a 500', async () => {
      const body = { message: 'Internal error', status: 'error', error: { code: -1, action: 'RETRY' } };
      mockedExecute.mockRejectedValue(axiosErrorWith(500, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Params Failed: "Internal error"', error: body, code: 500 });
    });

    it.each([
      ['an error object without a message', { error: { code: -1 } }],
      ['a page from a proxy', '<html>Bad gateway</html>'],
    ])('shows no text for a 502 that carries %s', async (_name, body) => {
      mockedExecute.mockRejectedValue(axiosErrorWith(502, body));

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Params Failed: undefined', error: body, code: 502 });
    });

    it('returns the generic error code when the request gets no response', async () => {
      const networkError = new AxiosError('Network Error', AxiosError.ERR_NETWORK);
      mockedExecute.mockRejectedValue(networkError);

      const result = await runGasless(true, buildTxnData());

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Params Failed: undefined', error: networkError, code: StatusCodes.Error });
    });
  });

  describe('buildAndSendTransaction failures', () => {
    const runTrade = () =>
      TradeTxnHandler.buildAndSendTransaction({
        request: { ...buildRequest(false), gasless: false },
        signer: {} as WalletClient,
        batchTransaction: false,
        rpcUrls: [],
      });

    it('returns the nested code and action when buildTx fails simulation with 417', async () => {
      mockedFetchBuild.mockRejectedValue(
        axiosErrorWith(417, { message: 'No route', status: 'error', error: { code: -3002, action: 'TRY_ANOTHER_ROUTE', message: 'No route' } }),
      );

      const result = await runTrade();

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Simulation Failed', error: 'No route', code: -3002, action: 'TRY_ANOTHER_ROUTE' });
    });

    it('returns the action and details when every provider fails and buildTx answers 422', async () => {
      const providerDetails = { providerErrors: { across: { message: 'UNKNOWN' } } };
      const body = { status: 'error', message: 'UNKNOWN', code: -1100, action: 'TRY_ANOTHER_ROUTE', details: providerDetails };
      mockedFetchBuild.mockRejectedValue(axiosErrorWith(422, body));

      const result = await runTrade();

      expect(result).toEqual({
        status: TxnStatus.error,
        errorMsg: 'UNKNOWN',
        error: body,
        code: 422,
        action: 'TRY_ANOTHER_ROUTE',
        details: providerDetails,
      });
    });

    it('shows the validation text that buildTx sends in the error field', async () => {
      const body = { status: 400, error: 'Invalid sender address', value: { sender: '0x12' } };
      mockedFetchBuild.mockRejectedValue(axiosErrorWith(400, body));

      const result = await runTrade();

      expect(result).toEqual({ status: TxnStatus.error, errorMsg: 'Params Failed: "Invalid sender address"', error: body, code: 400 });
    });
  });
});
