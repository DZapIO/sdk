import { StatusCodes, TxnStatus } from '../enums';

export type TransactionError = { status: Exclude<TxnStatus, TxnStatus.success>; error: any; errorMsg: string; code: StatusCodes };

export type ServiceErrorFields = {
  errorCode?: string;
  kind?: string;
  action?: string;
  retryable?: boolean;
  retryAfter?: number;
  requestId?: string;
};
