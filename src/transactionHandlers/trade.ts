import { Signer } from 'ethers';
import { WalletClient } from 'viem';
import { executeGaslessTxnData, fetchTradeBuildTxnData } from '../api';
import { viemChainsById } from '../chains';
import { exclusiveChainIds } from '../constants/chains';
import { PermitTypes } from '../constants/permit';
import { ContractVersion, StatusCodes, TxnStatus } from '../enums';
import {
  AdditionalInfo,
  DZapTransactionResponse,
  GaslessTradeBuildTxnResponse,
  HexString,
  TradeBuildTxnRequest,
  TradeBuildTxnResponse,
} from '../types';
import { isTypeSigner } from '../utils';
import { generateApprovalBatchCalls } from '../utils/eip-5792/batchApproveTokens';
import { BatchCallParams, sendBatchCalls } from '../utils/eip-5792/sendBatchCalls';
import { waitForBatchTransactionReceipt } from '../utils/eip-5792/waitForBatchTransactionReceipt';
import { handleViemTransactionError, isAxiosError, toApiTxnErrorResponse } from '../utils/errors';
import { HyperLiquidTxHandler } from './hyperliquid';
import PermitTxnHandler from './permit';

type GaslessSignedIntent = NonNullable<Awaited<ReturnType<typeof PermitTxnHandler.signGaslessUserIntent>>['data']>;

type BuildGaslessTxParams = {
  request: TradeBuildTxnRequest;
  signer: Signer | WalletClient;
  rpcUrls: string[];
  spender: HexString;
  txnData?: GaslessTradeBuildTxnResponse;
  txnStatusCallback?: (status: TxnStatus) => void;
};

class TradeTxnHandler {
  private static sendTransaction = async (
    signer: Signer | WalletClient,
    txnParams: { from: string; to: string; data: string; value: string; gasLimit?: string },
    chainId: number,
    additionalInfo: AdditionalInfo | undefined,
    updatedQuotes: Record<string, string>,
  ): Promise<DZapTransactionResponse> => {
    let txnHash: HexString;

    if (isTypeSigner(signer)) {
      const txnRes = await signer.sendTransaction({
        from: txnParams.from,
        to: txnParams.to,
        data: txnParams.data,
        value: txnParams.value,
        gasLimit: txnParams.gasLimit,
      });
      txnHash = txnRes.hash as HexString;
    } else {
      txnHash = await signer.sendTransaction({
        chain: viemChainsById[chainId],
        account: txnParams.from as HexString,
        to: txnParams.to as HexString,
        data: txnParams.data as HexString,
        value: BigInt(txnParams.value),
      });
    }

    return {
      status: TxnStatus.success,
      code: StatusCodes.Success,
      txnHash,
      additionalInfo,
      updatedQuotes,
    };
  };

  private static sendTxnWithBatch = async (
    request: TradeBuildTxnRequest,
    signer: WalletClient,
    txnParams: { from: string; to: string; data: string; value: string },
    chainId: number,
    additionalInfo: AdditionalInfo | undefined,
    updatedQuotes: Record<string, string>,
    multicallAddress?: HexString,
    rpcUrls?: string[],
  ): Promise<DZapTransactionResponse> => {
    const approvalBatchCalls = await generateApprovalBatchCalls({
      tokens: request.data.map((token) => ({
        address: token.srcToken as HexString,
        amount: token.amount,
      })),
      chainId,
      multicallAddress,
      sender: txnParams.from as HexString,
      spender: txnParams.to as HexString,
      rpcUrls,
    });

    const batchCalls: BatchCallParams[] = [
      ...approvalBatchCalls,
      {
        to: txnParams.to as HexString,
        data: txnParams.data as HexString,
        value: BigInt(txnParams.value),
      },
    ];

    // If no approvals are needed, send regular transaction for efficiency
    if (approvalBatchCalls.length === 0) {
      return this.sendTransaction(signer, txnParams, chainId, additionalInfo, updatedQuotes);
    }

    const batchResult = await sendBatchCalls(signer, batchCalls);
    if (!batchResult) {
      return {
        status: TxnStatus.error,
        errorMsg: 'Batch call failed',
        code: StatusCodes.Error,
      };
    }

    console.log('Waiting for batch transaction completion...');
    const receipt = await waitForBatchTransactionReceipt(signer, batchResult.id as HexString);
    console.log({ receipt });
    return {
      status: TxnStatus.success,
      code: StatusCodes.Success,
      txnHash: receipt.transactionHash as HexString,
      additionalInfo,
      updatedQuotes,
    };
  };

  public static buildAndSendTransaction = async ({
    request,
    signer,
    txnData,
    multicallAddress,
    batchTransaction = false,
    rpcUrls,
  }: {
    request: TradeBuildTxnRequest;
    signer: Signer | WalletClient;
    txnData?: TradeBuildTxnResponse;
    batchTransaction: boolean;
    multicallAddress?: HexString;
    rpcUrls?: string[];
  }): Promise<DZapTransactionResponse> => {
    try {
      const chainId = request.fromChain;
      let buildTxnResponseData: TradeBuildTxnResponse;

      // Build transaction data if not provided
      if (txnData) {
        buildTxnResponseData = txnData;
      } else {
        buildTxnResponseData = await fetchTradeBuildTxnData(request);
      }

      const { data, from, to, value, gasLimit, additionalInfo, updatedQuotes } = buildTxnResponseData;
      const txnParams = { from, to: to as HexString, data, value: value as string, gasLimit: gasLimit as string };

      if (chainId === exclusiveChainIds.hyperLiquid) {
        return HyperLiquidTxHandler.sendTransaction(
          signer,
          txnParams.from as HexString,
          buildTxnResponseData,
          chainId,
          additionalInfo,
          updatedQuotes,
        );
      }
      // Handle ethers signer (no batching support)
      if (batchTransaction && !isTypeSigner(signer)) {
        return this.sendTxnWithBatch(request, signer, txnParams, chainId, additionalInfo, updatedQuotes, multicallAddress, rpcUrls);
      }

      console.log('Using viem walletClient - sending regular transaction.');
      return this.sendTransaction(signer, txnParams, chainId, additionalInfo, updatedQuotes);
    } catch (error: unknown) {
      console.log({ error });
      if (isAxiosError(error)) {
        return toApiTxnErrorResponse(error);
      }
      return handleViemTransactionError({ error });
    }
  };

  private static resolveGaslessPermitType = (request: TradeBuildTxnRequest, transaction: GaslessTradeBuildTxnResponse['transaction']) =>
    transaction.permitType ?? (request.hasPermit2ApprovalForAllTokens ? PermitTypes.PermitBatchWitnessTransferFrom : PermitTypes.EIP2612Permit);

  private static buildGaslessPermit = (request: TradeBuildTxnRequest, signedIntent: GaslessSignedIntent) =>
    signedIntent.type === PermitTypes.EIP2612Permit
      ? {
          permitData: request.data.map((req) => {
            return {
              token: req.srcToken as HexString,
              amount: req.amount,
              permit: req.permitData as HexString,
            };
          }),
          gaslessIntentNonce: signedIntent.nonce?.toString(),
          gaslessIntentSignature: signedIntent.signature,
          gaslessIntentDeadline: signedIntent.deadline?.toString(),
        }
      : {
          batchPermitData: signedIntent.batchPermitData,
        };

  private static executeSignedGaslessTx = async (
    request: TradeBuildTxnRequest,
    txId: HexString,
    signedIntent: GaslessSignedIntent,
  ): Promise<DZapTransactionResponse> => {
    const gaslessTxResp: {
      status: TxnStatus;
      txnHash: HexString;
    } = await executeGaslessTxnData({
      chainId: request.fromChain,
      txId,
      permit: this.buildGaslessPermit(request, signedIntent),
    });
    if (gaslessTxResp.status !== TxnStatus.success) {
      throw new Error('Failed to execute gasless transaction');
    }
    return {
      status: TxnStatus.success,
      code: StatusCodes.Success,
      txnHash: gaslessTxResp.txnHash,
    };
  };

  public static buildGaslessTxAndSignPermit = async ({
    request,
    signer,
    rpcUrls,
    spender,
    txnData,
    txnStatusCallback,
  }: BuildGaslessTxParams): Promise<DZapTransactionResponse> => {
    try {
      const chainId = request.fromChain;

      const buildTxnResponseData: GaslessTradeBuildTxnResponse = txnData ?? (await fetchTradeBuildTxnData({ ...request, gasless: true }));
      const permitType = this.resolveGaslessPermitType(request, buildTxnResponseData.transaction);

      const txId = buildTxnResponseData.txId;
      const resp = await PermitTxnHandler.signGaslessUserIntent({
        tokens: request.data.map((req, index) => {
          return {
            address: req.srcToken as HexString,
            amount: req.amount,
            index: index,
          };
        }),
        chainId,
        rpcUrls,
        sender: request.sender,
        spender,
        signer,
        gasless: true,
        txId,
        service: 'trade',
        contractVersion: ContractVersion.v2,
        ...buildTxnResponseData.transaction,
        permitType,
      });

      if (resp.status === TxnStatus.success && resp.data) {
        txnStatusCallback?.(TxnStatus.waitingForExecution);
        return await this.executeSignedGaslessTx(request, txId, resp.data);
      }
      throw new Error('Gasless Transaction Failed');
    } catch (error: unknown) {
      console.log({ error });
      if (isAxiosError(error)) {
        return toApiTxnErrorResponse(error);
      }
      return handleViemTransactionError({ error });
    }
  };
}

export default TradeTxnHandler;
