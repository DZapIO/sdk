import { AxiosError } from 'axios';
import { AtomicReadyWalletRejectedUpgradeError, decodeAbiParameters, parseAbiParameters } from 'viem';
import { StatusCodes, TxnStatus } from '../enums';
import { contractErrorActions, ContractErrorResponse, DZapTransactionResponse, HexString } from '../types';
import { TransactionError } from '../types/error';

export const BRIDGE_ERRORS = {
  BridgeCallFailed: 'BridgeCallFailed',
};

export function getErrorName(errorString: string) {
  const match = errorString.match(/Error: (\w+)/);
  return match ? match[1] : null;
}

export const getRevertMsg = (res: string) => {
  if (res.length < 68) {
    return res;
  }
  const revertData = ('0x' + res.slice(10)) as HexString;
  const msg = decodeAbiParameters(parseAbiParameters('string'), revertData)[0];
  return msg;
};

export const isAxiosError = (error: unknown): error is AxiosError => {
  return Boolean(error) && (error as AxiosError).isAxiosError;
};

const REJECTED_REQUEST_STATUSES: number[] = [StatusCodes.BadRequest, StatusCodes.NotFound, StatusCodes.UnprocessableContent];

type ApiErrorBody = Partial<Pick<ContractErrorResponse, 'message' | 'code' | 'action' | 'details'>>;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

const isContractErrorAction = (value: unknown): value is keyof typeof contractErrorActions =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(contractErrorActions, value);

const parseApiErrorBody = (data: unknown): ApiErrorBody => {
  const body = isRecord(data) ? data : {};
  const nested = isRecord(body.error) ? body.error : {};
  const field = (key: keyof ApiErrorBody) => nested[key] ?? body[key];
  const message = field('message');
  const code = field('code');
  const action = field('action');
  return {
    message: typeof message === 'string' ? message : undefined,
    code: typeof code === 'number' ? code : undefined,
    action: isContractErrorAction(action) ? action : undefined,
    details: field('details'),
  };
};

const getUnstructuredMessage = (data: unknown) => {
  if (!isRecord(data)) return undefined;
  return data.message ?? (typeof data.error === 'string' ? data.error : undefined);
};

const hasStructuredError = (data: unknown, body: ApiErrorBody) => (isRecord(data) && isRecord(data.error)) || body.action !== undefined;

const isRejectedRequestStatus = (httpStatus: number) => REJECTED_REQUEST_STATUSES.includes(httpStatus);

export const toApiTxnErrorResponse = (error: AxiosError): DZapTransactionResponse => {
  const httpStatus = error.response?.status ?? StatusCodes.Error;
  const data = error.response?.data;
  const body = parseApiErrorBody(data);
  if (httpStatus === StatusCodes.SimulationFailure) {
    return {
      status: TxnStatus.error,
      errorMsg: 'Simulation Failed',
      error: body.message,
      code: body.code ?? httpStatus,
      action: body.action,
      details: body.details,
    };
  }
  const refusal = { status: TxnStatus.error, error: data ?? error, code: httpStatus };
  if (isRejectedRequestStatus(httpStatus) && hasStructuredError(data, body)) {
    return { ...refusal, errorMsg: body.message ?? 'Request Rejected', action: body.action, details: body.details };
  }
  return { ...refusal, errorMsg: 'Params Failed: ' + JSON.stringify(getUnstructuredMessage(data)) };
};

export const handleViemTransactionError = ({ error }: { error: any }): TransactionError => {
  if (error?.code === StatusCodes.WalletRPCFailure || error?.cause?.code === StatusCodes.WalletRPCFailure) {
    return {
      error,
      errorMsg: 'Too many requests, failure on user wallet',
      code: StatusCodes.WalletRPCFailure,
      status: TxnStatus.error,
    };
  }
  if (error?.code === StatusCodes.UserRejectedRequest || error?.cause?.code === StatusCodes.UserRejectedRequest) {
    return {
      error,
      errorMsg: 'Rejected by User',
      code: StatusCodes.UserRejectedRequest,
      status: TxnStatus.rejected,
    };
  }
  if (!Array.isArray(error?.metaMessages) || error.metaMessages.length === 0) {
    return {
      status: TxnStatus.error,
      error,
      errorMsg: error?.shortMessage || error?.message || 'An unknown error occurred.',
      code: StatusCodes.ContractExecutionError,
    };
  }

  let errMsg = error.shortMessage;

  const errName = getErrorName(error.metaMessages[0]);

  if (errName == BRIDGE_ERRORS.BridgeCallFailed) {
    let msg = error.metaMessages[1];
    try {
      msg = getRevertMsg(error.metaMessages[1].match(/\((.*?)\)/)[1]);
    } catch (err) {
      // pass
    }
    errMsg = `${BRIDGE_ERRORS.BridgeCallFailed} : ${msg}`;
  } else if (errName) {
    errMsg = errName;
  }
  return {
    status: TxnStatus.error,
    error,
    errorMsg: errMsg,
    code: StatusCodes.ContractExecutionError,
  };
};

export const isAtomicReadyWalletRejectedUpgradeError = (e: any) => {
  if (e.cause?.code === AtomicReadyWalletRejectedUpgradeError.code) {
    return true;
  }
  const details = e.cause?.details?.toLowerCase();
  const isTransactionError = e.name === 'TransactionExecutionError' || e.cause?.name === 'TransactionExecutionError';
  const hasRejectedUpgrade = details?.includes('rejected') && details?.includes('upgrade');
  const has7702ErrorCode = details?.includes('7702');

  return isTransactionError && (hasRejectedUpgrade || has7702ErrorCode);
};
