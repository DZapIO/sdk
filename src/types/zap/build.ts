import { HexString } from '..';
import { ZapPreExecutionStep, ZapPreExecutionStepData, ZapStep } from './step';
import { ZapFee } from './fee';
import { ZapAsset, ZapOutput, ZapPath } from './path';
import { ZapRefund } from './refund';

export type ZapRouteRequestPositionDetails = {
  nftId: string;
};

export type ZapRouteRequestPoolDetails = {
  lowerTick: number;
  upperTick: number;
  metadata?: unknown;
};

/** @deprecated Ignored by the server. The zap integrator and its fee wallet come from the API key passed to `DZapClient.getInstance`. */
export type ZapIntegratorConfig = {
  id: string;
  feeBps: number;
  wallet: string;
};

export type ZapBuildTxnResponse = {
  approvalData: {
    callTo: HexString;
    approveTo: HexString;
    amount: string;
  }[];
  /** returned to the user on top of `output` — positive-slippage dust and any rent given back */
  refund: ZapRefund[];
  /** every fee the route charges, across all of its steps */
  fees: ZapFee[];
  /** what the user spends per src token: the requested amount, or derived from the path when none is given */
  input: ZapAsset[];
  output: ZapOutput[];
  steps: ZapStep[];
  path: ZapPath[];
  preExecutionSteps?: ZapPreExecutionStep[];
};
export type ZapBuildTxnRequest = {
  srcToken: string;
  srcChainId: number;
  destToken: string;
  destChainId: number;
  recipient: string;
  refundee: string;
  slippage: number;
  account: string;
  /** @deprecated Ignored by the server. The zap integrator and its fee wallet come from the API key passed to `DZapClient.getInstance`. */
  integrator?: ZapIntegratorConfig;
  permitData?: string;
  preExecutionStepsData?: ZapPreExecutionStepData[];
  amount?: string;
  estimateGas?: boolean;
  positionDetails?: ZapRouteRequestPositionDetails;
  poolDetails?: ZapRouteRequestPoolDetails;
  allowedBridges?: string[];
  allowedDexes?: string[];
};
