import Axios, { CancelTokenSource } from 'axios';
import { Signer } from 'ethers';

import { Prettify, WalletClient } from 'viem';
import {
  broadcastTradeTx,
  broadcastZapTx,
  fetchAllSupportedChains,
  fetchAllTokens,
  fetchBalances,
  fetchCalculatedPoints,
  fetchGaslessTokens,
  fetchGaslessTokensByChain,
  fetchMultiTxStatus,
  fetchStatus,
  fetchTokenDetails,
  fetchTradeBuildTxnData,
  fetchTradeQuotes,
  fetchZapBuildTxnData,
  fetchZapBundleBuildTx,
  fetchZapBundleQuote,
  fetchZapChains,
  fetchZapPoolDetails,
  fetchZapPools,
  fetchZapPositions,
  fetchZapProviders,
  fetchZapQuote,
  fetchZapTxnStatus,
} from '../api';
import { config } from '../config';
import { Services } from '../constants';
import { ApprovalModes } from '../constants/approval';
import { PermitTypes } from '../constants/permit';
import { ContractVersion, StatusCodes, TxnStatus } from '../enums';
import { PriceService } from '../service/price';
import GenericTxnHandler from '../transactionHandlers/generic';
import PermitTxnHandler from '../transactionHandlers/permit';
import TradeTxnHandler from '../transactionHandlers/trade';
import ZapTxnHandler from '../transactionHandlers/zap';
import ZapPreExecutionStepHandler from '../zap/handlers/preExecutionStepHandler';
import {
  ApprovalMode,
  AvailableDZapServices,
  BroadcastTxParams,
  BroadcastTxResponse,
  CalculatePointsRequest,
  Chain,
  ChainData,
  EvmTxData,
  GasSignatureParams,
  GaslessTokensByChain,
  GaslessTradeBuildTxnResponse,
  HexString,
  OtherAvailableAbis,
  PermitMode,
  SignPermitResponse,
  TokenInfo,
  TokenPermitData,
  TokenResponse,
  TradeBuildTxnRequest,
  TradeBuildTxnResponse,
  TradeQuotesRequest,
  TradeQuotesResponse,
  TradeStatusResponse,
} from '../types';
import { DecodeTxnDataClientParams } from '../types/decoder';
import {
  ZapBuildTxnRequest,
  ZapBuildTxnResponse,
  ZapBundleRequest,
  ZapChains,
  ZapPoolDetails,
  ZapPoolDetailsRequest,
  ZapPoolsRequest,
  ZapPoolsResponse,
  ZapPositionsRequest,
  ZapPositionsResponse,
  ZapProviders,
  ZapQuoteRequest,
  ZapQuoteResponse,
  ZapStatusRequest,
  ZapPreExecutionStep,
  ZapStatusResponse,
  ZapTransactionStep,
  ZapPreExecutionResult,
} from '../types/zap';
import { getDZapAbi, getOtherAbis } from '../utils';
import { decodeTxnData } from '../utils/decoder';
import { BatchCallParams, sendBatchCalls, waitForBatchTransactionReceipt } from '../utils/eip-5792';
import { approveToken, getAllowance } from '../utils/erc20';
import { updateTokenListPrices } from '../utils/tokens';
import { updateQuotes } from '../utils/updateQuotes';

class DZapClient {
  private static instance: DZapClient;
  private cancelTokenSource: CancelTokenSource | null = null;
  private static chainConfig: ChainData | null = null;
  private priceService;
  private constructor() {
    this.priceService = new PriceService();
  }

  /**
   * Returns the singleton instance of DZapClient with an optional API key and custom RPC configuration.
   * This ensures only one instance of the client exists throughout the application lifecycle.
   *
   * @param apiKey - Optional DZap API key, sent as `x-api-key`; the server uses it to set the zap integrator and fee wallet
   * @param rpcUrlsByChainId - Optional mapping of chain IDs to custom RPC URLs for blockchain interactions
   * @returns The singleton DZapClient instance
   *
   * @example
   * ```typescript
   * // Basic initialization
   * const client = DZapClient.getInstance();
   *
   * // With an API key and custom RPC URLs
   * const clientWithRpc = DZapClient.getInstance('YOUR_API_KEY', {
   *   1: ['https://eth.llamarpc.com'],
   *   42161: ['https://arbitrum.llamarpc.com']
   * });
   * ```
   */
  public static getInstance(apiKey?: string, rpcUrlsByChainId?: Record<number, string[]>): DZapClient {
    if (!DZapClient.instance) {
      DZapClient.instance = new DZapClient();
    }
    if (apiKey) {
      config.setApiKey(apiKey);
    }
    if (rpcUrlsByChainId) {
      config.setRpcUrlsByChainId(rpcUrlsByChainId);
    }
    return DZapClient.instance;
  }

  /**
   * Fetches and caches all supported blockchain configurations by DZap.
   * The chain configuration includes contract addresses, supported features, and network details.
   * Results are cached to improve performance on subsequent calls.
   *
   * @returns Promise resolving to a mapping of chain IDs to their complete configuration objects
   *
   * @example
   * ```typescript
   * const chainConfig = await DZapClient.getChainConfig();
   * const ethereumConfig = chainConfig[1]; // Ethereum mainnet config
   * const arbitrumConfig = chainConfig[42161]; // Arbitrum config
   * ```
   */
  public static async getChainConfig(): Promise<ChainData> {
    if (!DZapClient.chainConfig) {
      const data = await fetchAllSupportedChains();
      const chains: ChainData = {};
      data.forEach((chain: Chain) => {
        if (!chains[chain.chainId]) {
          chains[chain.chainId] = chain;
        }
      });
      DZapClient.chainConfig = chains;
    }
    return DZapClient.chainConfig;
  }

  /**
   * Returns the Application Binary Interface (ABI) for a specific DZap service contract.
   * Use this to interact with DZap contracts directly or for custom contract operations.
   *
   * @param service - The DZap service name (swap, bridge, dca, or zap)
   * @returns The ABI array for the specified service contract
   *
   * @example
   * ```typescript
   * const swapAbi = DZapClient.getDZapAbi('swap');
   * const bridgeAbi = DZapClient.getDZapAbi('bridge');
   * ```
   */
  public static getDZapAbi(service: AvailableDZapServices, version: ContractVersion) {
    return getDZapAbi(service, version);
  }

  /**
   * Returns the Application Binary Interface (ABI) for non-core contracts used by the DZap protocol.
   * This includes contracts like ERC20, Permit2, and other auxiliary contracts.
   *
   * @param name - The contract name to get the ABI for
   * @returns The ABI array for the specified contract
   *
   * @example
   * ```typescript
   * const erc20Abi = DZapClient.getOtherAbi('ERC20');
   * const permit2Abi = DZapClient.getOtherAbi('Permit2');
   * ```
   */
  public static getOtherAbi = (name: OtherAvailableAbis) => {
    return getOtherAbis(name);
  };

  /**
   * Fetches the best available quotes for trade operations including swaps and bridges.
   * Quotes include pricing information, routes, fees, and estimated execution times.
   * The response includes price data updated with the latest market rates.
   *
   * @param request - The quotes request containing trade parameters and preferences
   * @returns Promise resolving to quotes response with available routes and pricing
   *
   * @example
   * ```typescript
   * const quotes = await client.getTradeQuotes({
   *   fromChain: 1,
   *   data: [{
   *     amount: '1000000', // 1 USDC
   *     srcToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
   *     destToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
   *     srcDecimals: 6,
   *     destDecimals: 18,
   *     toChain: 42161,
   *     slippage: 1
   *   }],
   *   account: '0x...'
   * });
   * ```
   */
  public async getTradeQuotes(request: TradeQuotesRequest): Promise<TradeQuotesResponse> {
    const quotes: TradeQuotesResponse = await fetchTradeQuotes(request);
    const chainConfig = await DZapClient.getChainConfig();
    if (chainConfig === null) {
      return quotes;
    }
    return updateQuotes(quotes, request, this.priceService, chainConfig);
  }

  /**
   * Builds transaction data for trade operations without executing the transaction.
   * This prepares all necessary transaction parameters including calldata, gas estimates, and routing information.
   * Use this when you want to review transaction details before execution or handle signing separately.
   *
   * @param request - The build transaction request containing trade details and execution parameters
   * @returns Promise resolving to complete transaction data ready for signing and execution
   *
   * @example
   * ```typescript
   * const txData = await client.buildTradeTxn({
   *   fromChain: 1,
   *   sender: '0x...',
   *   refundee: '0x...',
   *   data: [{
   *     amount: '1000000',
   *     srcToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
   *     destToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2',
   *     protocol: 'uniswap',
   *     recipient: '0x...',
   *     slippage: 1
   *   }]
   * });
   * ```
   */
  public async buildTradeTxn(request: TradeBuildTxnRequest): Promise<TradeBuildTxnResponse> {
    return await fetchTradeBuildTxnData(request);
  }

  /**
   * Fetches the current status of trade transactions including swaps and bridges.
   * Can check single transactions and provides detailed execution status.
   * For cross-chain transactions, this tracks the complete bridge process across both chains.
   *
   * @param params - Configuration object for status checking
   * @param params.txHash - Transaction hash for single transaction status (requires chainId)
   * @param params.chainId - Chain ID for single transaction status (required with txHash or txId)
   * @param params.txId - Transaction ID for single transaction status (requires chainId)
   * @returns Promise resolving to status response(s) with transaction state and details
   *
   * @example
   * ```typescript
   * // Single transaction status
   * const status = await client.getTradeTxnStatus({
   *   txHash: '0x123...',
   *   chainId: '1'
   * });
   * ```
   */
  public getTradeTxnStatus(params: { txHash: string; chainId: number } | { txId: string; chainId: number }): Promise<TradeStatusResponse> {
    return fetchStatus(params);
  }

  /**
   * Fetches the current status of trade transactions including swaps and bridges.
   * Can check single or multiple transactions and provides detailed execution status.
   * For cross-chain transactions, this tracks the complete bridge process across both chains.
   *
   * @param params - Configuration object for status checking
   * @param params.txHashes - Comma-separated transaction hashes (requires chainIds)
   * @param params.chainIds - Comma-separated chain IDs aligned to txHashes or txIds
   * @param params.txIds - Comma-separated transaction IDs (requires chainIds)
   * @returns Promise resolving to status response(s) with transaction state and details
   *
   * @example
   * ```typescript
   *
   * // Multiple transactions status
   * const multiStatus = await client.getTradeMultiTxnStatus({
   *   txHashes: '0x123...,0x456...',
   *   chainIds: '1,42161'
   * });
   * ```
   */
  public getTradeMultiTxnStatus(
    params: { txHashes: string; chainIds: string } | { txIds: string; chainIds: string },
  ): Promise<TradeStatusResponse[]> {
    return fetchMultiTxStatus(params);
  }

  /**
   * Fetches all blockchain networks supported by the DZap protocol.
   * Returns comprehensive configuration data including contract addresses, features, and network parameters.
   *
   * @returns Promise resolving to mapping of chain IDs to complete chain configuration objects
   *
   * @example
   * ```typescript
   * const supportedChains = await client.getAllSupportedChains();
   * const chainIds = Object.keys(supportedChains);
   * console.log('Supported chains:', chainIds);
   * ```
   */
  public getAllSupportedChains(): Promise<ChainData> {
    return fetchAllSupportedChains();
  }

  /**
   * Fetches all available tokens for a specific blockchain with optional account-specific data.
   * Token data includes metadata, prices, and optionally user balances.
   * Prices are automatically updated using the integrated price service for accurate market data.
   *
   * @param chainId - The blockchain network ID to fetch tokens for
   * @param source - Optional source identifier for filtered token lists
   * @param account - Optional wallet address to include balance information
   * @returns Promise resolving to token list with metadata and updated pricing information
   *
   * @example
   * ```typescript
   * // Get all tokens on Ethereum
   * const ethTokens = await client.getAllTokens(1);
   *
   * // Get tokens with user balances
   * const tokensWithBalances = await client.getAllTokens(1, undefined, '0x...');
   *
   * // Get tokens from specific source
   * const curatedTokens = await client.getAllTokens(1, 'coingecko');
   * ```
   */
  public async getAllTokens(chainId: number, source?: string, account?: string) {
    try {
      const [tokensResult, chainConfigResult] = await Promise.allSettled([fetchAllTokens(chainId, source, account), DZapClient.getChainConfig()]);

      const tokens = tokensResult.status === 'fulfilled' ? tokensResult.value : {};
      const chainConfig = chainConfigResult.status === 'fulfilled' ? chainConfigResult.value : null;

      if (!chainConfig) return tokens;

      return await updateTokenListPrices(tokens, chainId, chainConfig, this.priceService);
    } catch (error) {
      console.error('Error fetching or updating tokens:', error);
      return {};
    }
  }

  /**
   * Fetches every token that supports gasless execution, across all chains where gasless is enabled.
   * Use this to decide whether a trade can be executed gaslessly before requesting a quote:
   * a token missing from this list cannot pay its own gas and must be traded with a regular transaction.
   *
   * Each token carries a `permit` field describing which authorization methods it supports
   * (`permit.eip2612.supported` / `permit.permit2.supported`), which determines the gasless flow to use.
   *
   * @returns Promise resolving to gasless tokens grouped by chain ID, then keyed by token address
   *
   * @example
   * ```typescript
   * const gaslessTokens = await client.getAllGaslessTokens();
   *
   * // Chains where gasless is available
   * console.log('Gasless chains:', Object.keys(gaslessTokens));
   *
   * // Check a specific token
   * const usdcOnArbitrum = gaslessTokens[42161]?.['0xaf88d065e77c8cC2239327C5EDb3A432268e5831'];
   * console.log('USDC gasless supported:', !!usdcOnArbitrum);
   * ```
   */
  public getAllGaslessTokens(): Promise<GaslessTokensByChain> {
    return fetchGaslessTokens();
  }

  /**
   * Fetches the tokens that support gasless execution on a single chain.
   * Prefer this over {@link DZapClient.getAllGaslessTokens} when you only care about one network.
   *
   * Token addresses are returned checksummed, so normalize the address you look up
   * (for example with `formatToken`) before indexing into the response.
   *
   * @param chainId - The blockchain network ID to fetch gasless tokens for
   * @returns Promise resolving to gasless tokens keyed by token address (empty object if the chain has none)
   *
   * @example
   * ```typescript
   * const gaslessTokens = await client.getGaslessTokens(42161);
   *
   * const usdc = '0xaf88d065e77c8cC2239327C5EDb3A432268e5831';
   * if (gaslessTokens[usdc]) {
   *   console.log('USDC supports gasless, eip2612:', gaslessTokens[usdc].permit?.eip2612.supported);
   * }
   * ```
   */
  public getGaslessTokens(chainId: number): Promise<TokenResponse> {
    return fetchGaslessTokensByChain(chainId);
  }

  /**
   * Fetches comprehensive details for a specific token on a blockchain network.
   * Can include token metadata, current market price, and user-specific balance information.
   *
   * @param tokenAddress - The contract address of the token to fetch details for
   * @param chainId - The blockchain network ID where the token exists
   * @param account - Optional wallet address to include balance information
   * @param includeBalance - Optional flag to include user balance data
   * @param includePrice - Optional flag to include current market price
   * @returns Promise resolving to detailed token information object
   *
   * @example
   * ```typescript
   * // Get basic token details
   * const tokenInfo = await client.getTokenDetails(
   *   '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
   *   1 // Ethereum
   * );
   *
   * // Get token details with balance and price
   * const fullTokenInfo = await client.getTokenDetails(
   *   '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
   *   1,
   *   '0x...', // user address
   *   true, // include balance
   *   true  // include price
   * );
   * ```
   */
  public async getTokenDetails(
    tokenAddress: string,
    chainId: number,
    account?: string,
    includeBalance?: boolean,
    includePrice?: boolean,
  ): Promise<TokenInfo> {
    return await fetchTokenDetails(tokenAddress, chainId, account, includeBalance, includePrice);
  }

  /**
   * Fetches comprehensive details for multiple tokens on a blockchain network.
   * Can include token metadata, current market price, and user-specific balance information.
   *
   * @param tokenAddresses - Array of contract addresses of the tokens to fetch details for
   * @param chainId - The blockchain network ID where the tokens exist
   * @param account - Optional wallet address to include balance information
   * @param includeBalance - Optional flag to include user balance data
   * @param includePrice - Optional flag to include current market price
   * @returns Promise resolving to detailed token information object
   *
   * @example
   * ```typescript
   * // Get basic token details
   * const tokenInfo = await client.getTokenDetails(
   *   '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
   *   1 // Ethereum
   * );
   *
   * // Get token details with balance and price
   * const fullTokenInfo = await client.getTokenDetails(
   *   '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
   *   1,
   *   '0x...', // user address
   *   true, // include balance
   *   true  // include price
   * );
   * ```
   */

  public async getTokensDetails(
    tokenAddresses: string[],
    chainId: number,
    account?: string,
    includeBalance?: boolean,
    includePrice?: boolean,
  ): Promise<Record<string, TokenInfo> | TokenInfo> {
    return await fetchTokenDetails(tokenAddresses, chainId, account, includeBalance, includePrice);
  }

  /**
   * Fetches current market prices for multiple tokens on a specific blockchain.
   * Utilizes integrated price providers to ensure accurate and up-to-date pricing information.
   *
   * @param tokenAddresses - Array of token contract addresses to fetch prices for
   * @param chainId - The blockchain network ID where the tokens exist
   * @returns Promise resolving to mapping of token addresses to their current prices (or null if unavailable)
   *
   * @example
   * ```typescript
   * const prices = await client.getTokenPrices([
   *   '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
   *   '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2' // WETH
   * ], 1);
   *
   * console.log('USDC price:', prices['0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48']);
   * console.log('WETH price:', prices['0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2']);
   * ```
   */
  public async getTokenPrices(tokenAddresses: string[], chainId: number): Promise<Record<string, string | null>> {
    const chainConfig = await DZapClient.getChainConfig();
    return await this.priceService.getPrices({ chainId, tokenAddresses, chainConfig });
  }

  /**
   * Executes a complete trade operation (swap/bridge) with transaction building and sending.
   * This is a convenience method that combines building and executing a transaction in one call.
   * If txnData is provided, it skips the build step and directly executes the transaction.
   * If txnData is not provided, it first builds the transaction using the request data, then executes it.
   *
   * @param params - Configuration object for the trade operation
   * @param params.request - The build transaction request containing trade details (tokens, amounts, etc.)
   * @param params.signer - The wallet signer (ethers Signer or viem WalletClient) to sign and send the transaction
   * @param params.txnData - Optional pre-built transaction data. If provided, skips the build step
   * @param params.batchTransaction - Optional flag to enable batch transaction. If true, the transaction will be sent as a batch transaction with EIP-5792.
   * @param params.rpcUrls - Optional custom RPC URLs for blockchain interactions
   * @returns Promise resolving to the transaction execution result
   *
   * @example
   * ```typescript
   * // Execute a swap trade
   * const result = await dZapClient.trade({
   *   request: {
   *     fromChain: 1,
   *     sender: '0x...',
   *     data: [{
   *       amount: '1000000', // 1 USDC
   *       srcToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
   *       destToken: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', // WETH
   *       // ... other trade parameters
   *     }]
   *   },
   *   signer: walletClient
   * });
   * ```
   */
  public async trade({
    request,
    signer,
    txnData,
    batchTransaction = false,
    rpcUrls,
  }: {
    request: TradeBuildTxnRequest;
    signer: Signer | WalletClient;
    txnData?: TradeBuildTxnResponse;
    batchTransaction?: boolean;
    rpcUrls?: string[];
  }) {
    const chainConfig = await DZapClient.getChainConfig();

    return await TradeTxnHandler.buildAndSendTransaction({
      request,
      signer,
      txnData,
      batchTransaction,
      multicallAddress: chainConfig?.[request.fromChain]?.multicallAddress,
      rpcUrls,
    });
  }

  /**
   * Executes a complete gasless trade operation (swap/bridge) with transaction building and sending.
   * This is a convenience method that combines building and executing a transaction with permit in one call.
   * If txnData is provided, it skips the build step and directly executes the transaction.
   * If txnData is not provided, it first builds the transaction using the request data, then executes it.
   *
   * @param params - Configuration object for the trade operation
   * @param params.request - The build transaction request containing trade details (tokens, amounts, etc.)
   * @param params.signer - The wallet signer (ethers Signer or viem WalletClient) to sign and send the transaction
   * @param params.txnData - Optional pre-built gasless transaction data. If provided, skips the build step
   * @param params.txnStatusCallback - Optional callback to notify the status of the transaction execution
   * @returns Promise resolving to the transaction execution result
   *
   * @example
   * ```typescript
   * const result = await dZapClient.tradeGasless({
   *   request: {
   *     integratorId: 'dzap',
   *     fromChain: 1,
   *     sender: '0x...',
   *     refundee: '0x...',
   *     gasless: true,
   *     data: [{
   *       amount: '1000000',
   *       srcToken: '0xA0b8...eB48',
   *       destToken: '0xC02a...6Cc2',
   *       srcDecimals: 6,
   *       destDecimals: 18,
   *       toChain: 42161,
   *       selectedRoute: 'uniswap',
   *       recipient: '0x...',
   *       slippage: 1
   *     }]
   *   },
   *   signer: walletClient,
   *   // Optionally skip build:
   *   txnData: {
   *     txId: '0x...',
   *     keccakTxId: '0x...',
   *     executorFeesHash: '0x...',
   *     swapDataHash: '0x...',
   *     adapterDataHash: '0x...',
   *     txType: 'swap' // example only; depends on GaslessTxType keys
   *   }
   * });
   * ```
   */
  public async tradeGasless({
    request,
    signer,
    txnData,
    txnStatusCallback,
  }: {
    request: TradeBuildTxnRequest;
    signer: Signer | WalletClient;
    txnData?: GaslessTradeBuildTxnResponse;
    txnStatusCallback?: (status: TxnStatus) => void;
  }) {
    const spender = (await this.getDZapContractAddress({ chainId: request.fromChain, service: Services.trade })) as HexString;
    return await TradeTxnHandler.buildGaslessTxAndSignPermit({
      request,
      signer,
      rpcUrls: config.getRpcUrlsByChainId(request.fromChain),
      spender,
      txnData,
      txnStatusCallback,
    });
  }

  /**
   * Sends a pre-built transaction using the provided signer and transaction data.
   * This method handles the actual blockchain interaction for transaction execution.
   * Use this when you have already built transaction data and want to execute it.
   *
   * @param params - Configuration object for transaction sending
   * @param params.chainId - The blockchain network ID where the transaction will be executed
   * @param params.signer - The wallet signer (ethers Signer or viem WalletClient) to sign and send the transaction
   * @param params.txnData - Complete transaction data including calldata, value, and gas parameters
   * @returns Promise resolving to the transaction execution result
   *
   * @example
   * ```typescript
   * const result = await client.sendTransaction({
   *   chainId: 1,
   *   signer: walletClient,
   *   txnData: {
   *     to: '0x...',
   *     data: '0x...',
   *     value: '0',
   *     gasLimit: '21000'
   *   }
   * });
   * ```
   */
  public async sendTransaction({ chainId, signer, txnData }: { chainId: number; signer: Signer | WalletClient; txnData: EvmTxData }) {
    return await GenericTxnHandler.sendTransaction({
      signer,
      chainId,
      ...txnData,
    });
  }

  /**
   * Waits for a batch transaction to be mined and returns the transaction receipt.
   *
   * @param params - Configuration object for transaction sending
   * @param params.walletClient - The wallet client
   * @param params.batchHash - The hash of the batch transaction
   * @returns Promise resolving to the transaction execution result
   *
   * @example
   * ```typescript
   * const result = await client.waitForBatchTransactionReceipt({
   *   walletClient: walletClient,
   *   batchHash: '0x...',
   * });
   * ```
   */
  public async waitForBatchTransactionReceipt({ walletClient, batchHash }: { walletClient: WalletClient; batchHash: HexString }) {
    return await waitForBatchTransactionReceipt(walletClient, batchHash);
  }

  /**
   * Decodes and interprets transaction data for DZap protocol operations on any supported chain type,
   * resolving the swap info and the actual fromAmount/returnToAmount of each swap.
   * On EVM the swap info is parsed from the transaction receipt's events. Solana and Sui have no such
   * event, so the caller-supplied `eventSwapInfo` (e.g. the quoted swap info) is patched with the
   * amounts the transaction actually moved.
   *
   * @param params - Configuration object for transaction decoding
   * @param params.data - EVM: the transaction receipt to decode, fetched by `txHash` when omitted
   * @param params.txHash - The transaction hash, signature or digest; required on non-EVM chains
   * @param params.eventSwapInfo - Non-EVM: the swap info to patch with the actual amounts
   * @param params.service - The DZap service type that generated the transaction
   * @param params.chainId - The blockchain network ID where the transaction occurred
   * @param params.rpcUrls - Optional custom RPC URLs to read the transaction from. Sui is read through Sui's public GraphQL server, so these are not used there
   * @returns Promise resolving to the swap info and failed swap pairs. `isAmountPatched` tells whether the
   * amounts were read from the transaction; when they could not be, the swap info is returned as given and
   * `amountPatchError` says why.
   *
   * @example
   * ```typescript
   * const decodedData = await client.decodeTxnData({
   *   data: transactionReceipt,
   *   service: 'swap',
   *   chainId: 1
   * });
   *
   * console.log('Decoded transaction:', decodedData);
   * ```
   */
  public async decodeTxnData(params: DecodeTxnDataClientParams) {
    const chainConfig = await DZapClient.getChainConfig();
    return decodeTxnData({ ...params, chainsConfig: chainConfig });
  }

  /**
   * Calculates DZap reward points for completed trade operations including swaps and bridges.
   * Points are awarded based on transaction volume, frequency, and other protocol-specific metrics.
   * These points may be used for protocol governance, rewards, or other incentive programs.
   *
   * @param request - The points calculation request containing transaction details and user information
   * @returns Promise resolving to calculated points information
   *
   * @example
   * ```typescript
   * const pointsResult = await client.calculatePoints({
   *   userAddress: '0x...',
   *   transactionHash: '0x...',
   *   chainId: 1,
   *   // ... other required parameters
   * });
   *
   * console.log('Earned points:', pointsResult.points);
   * ```
   */
  public async calculatePoints(request: CalculatePointsRequest): Promise<{ points: number }> {
    return await fetchCalculatedPoints(request);
  }

  /**
   * Retrieves the deployed contract address for a specific DZap service on a given blockchain.
   * Different services (swap, bridge, dca, zap) may use different contract addresses.
   * This method ensures you get the correct contract address for the intended operation.
   *
   * @param params - Configuration object for contract address lookup
   * @param params.chainId - The blockchain network ID to get the contract address for
   * @param params.service - The DZap service type to get the contract address for
   * @returns Promise resolving to the contract address string
   *
   * @example
   * ```typescript
   * const swapContract = await client.getDZapContractAddress({
   *   chainId: 1,
   *   service: 'swap'
   * });
   *
   * const zapContract = await client.getDZapContractAddress({
   *   chainId: 42161,
   *   service: 'zap'
   * });
   * ```
   */
  public async getDZapContractAddress({ chainId, service }: { chainId: number; service: AvailableDZapServices }): Promise<string> {
    const chainConfig = await DZapClient.getChainConfig();
    if (!chainConfig[chainId].isEnabled || !chainConfig) {
      throw new Error('Chains config not found');
    }

    const chainData = chainConfig[chainId];
    if (!chainData?.contracts) {
      throw new Error(`No contracts found for chain: ${chainId}`);
    }
    const contractMap: Record<AvailableDZapServices, string | undefined> = {
      [Services.trade]: chainData.contracts.router,
      [Services.dca]: chainData.contracts.dca,
      [Services.zap]: chainData.contracts.zap,
    };

    const contractAddress = contractMap[service];

    if (!contractAddress) {
      throw new Error(`Contract not found for service "${service}" on chain: ${chainId}`);
    }

    return contractAddress;
  }

  /**
   * Checks current token allowances for a sender address across multiple tokens.
   * This method supports different approval modes (ERC20, Permit2, AutoPermit) and provides
   * detailed information about required approvals and signatures for trade execution.
   *
   * @param params - Configuration object for allowance checking
   * @param params.chainId - The blockchain network ID to check allowances on
   * @param params.sender - The wallet address to check allowances for
   * @param params.tokens - Array of token objects containing address and amount information
   * @param params.rpcUrls - Optional custom RPC URLs for blockchain interactions
   * @param params.service - The DZap service that will spend the tokens
   * @param params.mode - Optional approval mode (defaults to AutoPermit for optimal UX)
   * @param params.spender - Optional custom spender address (if not using default DZap contract)
   * @returns Promise resolving to allowance information including current allowances and required actions
   *
   * @example
   * ```typescript
   * const { status, data } = await client.getAllowance({ chainId, sender, tokens, service });
   * const { allowance, type } = data[token]!;
   * ```
   */
  public async getAllowance({
    chainId,
    sender,
    tokens,
    service,
    rpcUrls,
    spender,
    mode = ApprovalModes.AutoPermit,
  }: {
    chainId: number;
    sender: HexString;
    tokens: { address: HexString; amount: string; permit?: TokenPermitData }[];
    service: AvailableDZapServices;
    rpcUrls?: string[];
    spender?: HexString; // Optional custom spender address
    mode?: ApprovalMode;
  }) {
    const chainConfig = await DZapClient.getChainConfig();
    const spenderAddress = spender || ((await this.getDZapContractAddress({ chainId, service })) as HexString);
    const multicallAddress = chainConfig?.[chainId]?.multicallAddress;
    return await getAllowance({
      chainId,
      sender,
      tokens,
      rpcUrls: rpcUrls || config.getRpcUrlsByChainId(chainId),
      mode,
      spender: spenderAddress,
      multicallAddress,
    });
  }

  /**
   * Approves tokens for spending by DZap contracts with support for multiple approval modes.
   * This method automatically determines the appropriate spender address based on the approval mode (if not specified)
   * and handles transaction submission with optional callback for status updates.
   *
   * @param params - Configuration object for token approval
   * @param params.chainId - The blockchain network ID to execute approvals on
   * @param params.signer - The wallet signer to sign approval transactions
   * @param params.sender - The wallet address that owns the tokens
   * @param params.rpcUrls - Optional custom RPC URLs for blockchain interactions
   * @param params.tokens - Array of token objects containing address and amount to approve
   * @param params.approvalTxnCallback - Optional callback function for approval transaction status updates
   * @param params.mode - Optional approval mode (defaults to AutoPermit for optimal UX)
   * @param params.spender - Optional custom spender address (if not using default DZap contract)
   * @param params.service - The DZap service that will spend the approved tokens
   * @returns Promise resolving to approval transaction results
   *
   * @example
   * ```typescript
   * const approvalResult = await client.approve({
   *   chainId: 1,
   *   signer: walletClient,
   *   sender: '0x...',
   *   tokens: [
   *     { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', amount: '1000000' }
   *   ],
   *   service: 'swap',
   *   mode: ApprovalModes.Permit2,
   *   approvalTxnCallback: async ({ txnDetails, address }) => {
   *     console.log(`Approval for ${address}:`, txnDetails);
   *   }
   * });
   * ```
   */
  public async approve({
    chainId,
    signer,
    tokens,
    approvalTxnCallback,
    service,
    mode = ApprovalModes.AutoPermit,
    rpcUrls,
    spender,
  }: {
    chainId: number;
    signer: WalletClient | Signer;
    tokens: { address: HexString; amount: string }[];
    approvalTxnCallback?: ({
      txnDetails,
      address,
    }: {
      txnDetails: { txnHash: string; code: StatusCodes; status: TxnStatus };
      address: HexString;
    }) => Promise<TxnStatus | null>;
    service: AvailableDZapServices;
    spender?: HexString; // Optional custom spender address
    rpcUrls?: string[];
    mode?: ApprovalMode;
  }) {
    const spenderAddress = spender || ((await this.getDZapContractAddress({ chainId, service })) as HexString);
    return await approveToken({
      chainId,
      signer,
      rpcUrls: rpcUrls || config.getRpcUrlsByChainId(chainId),
      tokens,
      approvalTxnCallback,
      mode,
      spender: spenderAddress,
    });
  }

  /**
   * Signs permit data for gas-less token approvals using EIP-2612 or Permit2 standards.
   * This method enables users to authorize token spending without paying gas fees for approval transactions.
   * The signed permits can then be used in subsequent trade transactions.
   *
   * @param params - Configuration object for permit signing
   * @param params.chainId - The blockchain network ID where tokens exist
   * @param params.sender - The wallet address that owns the tokens
   * @param params.tokens - Array of token objects containing address and amount information
   * @param params.service - The DZap service that will use the permit
   * @param params.rpcUrls - Optional custom RPC URLs for blockchain interactions
   * @param params.signer - The wallet signer to sign permit messages
   * @param params.permitType - Optional permit type (defaults to AutoPermit for optimal compatibility)
   * @param params.signatureCallback - Optional callback function for each completed signature
   * @param params.spender - Optional custom spender address (if not using default DZap contract)
   * @returns Promise resolving to a {@link SignPermitResponse}, narrowed by the requested `permitType`:
   *   - `AutoPermit` (default): `PermitSingleResponse | PermitBatchResponse | PermitErrorResponse` — the
   *     effective mode is chosen at runtime, so narrow with `'batchPermitData' in result`.
   *   - `PermitBatchWitnessTransferFrom`: `PermitBatchResponse | PermitErrorResponse`. If batch cannot be
   *     fulfilled (e.g. a v1 contract or batch permits disabled) the result is an error rather than a
   *     silent single-permit downgrade, so `batchPermitData` is guaranteed present on success.
   *   - Any other (single) mode: `PermitSingleResponse | PermitErrorResponse`.
   *   Always check `status === TxnStatus.success` before reading mode-specific fields.
   *
   * @example
   * ```typescript
   * // Explicit batch request -> result is typed PermitBatchResponse | PermitErrorResponse
   * const result = await client.sign({
   *   chainId: 1,
   *   sender: '0x...',
   *   tokens: [
   *     { address: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', amount: '1000000' }
   *   ],
   *   service: 'swap',
   *   signer: walletClient,
   *   permitType: PermitTypes.PermitBatchWitnessTransferFrom,
   * });
   *
   * if (result.status === TxnStatus.success) {
   *   console.log('batch permit:', result.batchPermitData);
   * } else {
   *   console.log('batch permit could not be produced:', result.code);
   * }
   * ```
   */
  public async sign<T extends PermitMode = PermitMode>(
    params: Prettify<
      Omit<GasSignatureParams, 'spender' | 'permitType' | 'rpcUrls' | 'gasless' | 'contractVersion'> & {
        spender?: HexString;
        permitType?: T;
        rpcUrls?: string[];
        service: AvailableDZapServices;
      }
    >,
  ): Promise<SignPermitResponse<T>> {
    const { service, chainId } = params;
    const spenderAddress = params?.spender || ((await this.getDZapContractAddress({ chainId, service })) as HexString);
    const chainConfig = await DZapClient.getChainConfig();

    const permitType = params?.permitType || PermitTypes.AutoPermit;

    const request = {
      ...params,
      rpcUrls: params?.rpcUrls || config.getRpcUrlsByChainId(chainId),
      permitType,
      spender: spenderAddress,
      gasless: false,
      contractVersion: chainConfig[chainId]?.version || ContractVersion.v1,
    } as GasSignatureParams;
    return await PermitTxnHandler.signPermit(request);
  }

  /**
   * Executes a multi-step zap transaction using pre-built transaction steps or building from request.
   * Zap operations typically involve multiple protocol interactions (swaps, liquidity provision, staking)
   * combined into a single atomic transaction for improved user experience and gas efficiency.
   *
   * @param params - Configuration object for zap execution
   * @param params.request - The zap build request containing operation parameters
   * @param params.signer - The wallet signer to sign and execute the transaction
   * @param params.steps - Optional array of pre-built transaction steps (if not provided, will build from request)
   * @param params.preExecutionSteps - Optional steps from a quote that must be signed before the route can be built.
   *   Their signatures are sent with the buildTx request; routes that ask for them cannot be built without them.
   * @param params.rpcUrls - Optional custom RPC URLs for blockchain interactions
   * @returns Promise resolving to zap transaction execution result
   *
   * @example
   * ```typescript
   * // Execute zap with request (will build and execute)
   * const zapResult = await client.zap({
   *   request: {
   *     srcChainId: 1,
   *     destChainId: 1,
   *     srcToken: '0x...',
   *     destToken: '0x...',
   *     amount: '1000000',
   *     account: '0x...'
   *   },
   *   signer: walletClient
   * });
   *
   * // Execute zap with pre-built steps
   * const zapResult2 = await client.zap({
   *   request: zapRequest,
   *   steps: zapBuild.steps,
   *   signer: walletClient
   * });
   * ```
   */
  public async zap({
    request,
    steps,
    preExecutionSteps,
    signer,
    rpcUrls,
  }: {
    request: ZapBuildTxnRequest | ZapBundleRequest;
    signer: WalletClient | Signer;
    steps?: ZapTransactionStep[];
    preExecutionSteps?: ZapPreExecutionStep[];
    rpcUrls?: string[];
  }) {
    const chainId = 'srcChainId' in request ? request.srcChainId : request.actions[0].srcChainId;
    return await ZapTxnHandler.zap({
      request,
      steps,
      preExecutionSteps,
      signer,
      rpcUrls: rpcUrls || config.getRpcUrlsByChainId(chainId),
    });
  }

  /**
   * Signs the pre-execution steps a zap quote asked for and returns the data to send with the
   * following buildTx request.
   *
   * Some routes (Aave borrows, for instance) cannot be built until the account has signed a
   * typed-data payload the quote hands back — the signature is embedded in the route itself, so it
   * has to exist before the route does. Building without it fails server-side.
   *
   * @param params.preExecutionSteps - The `preExecutionSteps` from a quote response
   * @param params.signer - The wallet signer asked to sign each step
   * @param params.account - Signing account; resolved from the signer when omitted
   * @returns On success, `preExecutionStepsData` to pass on the buildTx request; otherwise the failure
   * (including `status: rejected` when the user cancels the signature)
   *
   * @example
   * ```typescript
   * const quote = await client.getZapBundleQuote(request);
   * const result = await client.prepareZapPreExecutionData({
   *   preExecutionSteps: quote.preExecutionSteps,
   *   signer: walletClient,
   * });
   * if (result.status !== TxnStatus.success || !('preExecutionStepsData' in result)) return result;
   * const route = await client.buildZapBundleTx({ ...request, preExecutionStepsData: result.preExecutionStepsData });
   * ```
   */
  public async prepareZapPreExecutionData({
    preExecutionSteps,
    signer,
    account,
  }: {
    preExecutionSteps?: ZapPreExecutionStep[];
    signer: WalletClient | Signer;
    account?: string;
  }): Promise<ZapPreExecutionResult> {
    return await ZapPreExecutionStepHandler.handle({ steps: preExecutionSteps, signer, account });
  }

  /**
   * Builds comprehensive transaction data for zap operations without executing them.
   * This method prepares all necessary steps, routing information, and transaction parameters
   * for complex multi-protocol interactions. The resulting data can be used with the zap method.
   *
   * @param request - The zap build request containing operation parameters and preferences
   * @returns Promise resolving to complete zap transaction data with execution steps
   *
   * @example
   * ```typescript
   * const zapTxData = await client.buildZapTxn({
   *   srcChainId: 1,
   *   destChainId: 1,
   *   account: '0x...',
   *   srcToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', // USDC
   *   destToken: '0x...', // LP token or protocol-specific token
   *   amount: '1000000',
   *   recipient: '0x...',
   *   refundee: '0x...',
   *   slippage: 1
   * });
   *
   * console.log('Zap steps:', zapTxData.steps);
   * ```
   */
  public async buildZapTxn(request: ZapBuildTxnRequest): Promise<ZapBuildTxnResponse> {
    if (this.cancelTokenSource) {
      this.cancelTokenSource.cancel('Cancelled due to new request');
    }
    this.cancelTokenSource = Axios.CancelToken.source();
    const route: ZapBuildTxnResponse = (await fetchZapBuildTxnData(request, this.cancelTokenSource.token)).data;
    return route;
  }

  /**
   * Fetches pricing and routing information for zap operations without building full transactions.
   * This provides cost estimates, optimal routes, and feasibility analysis for complex multi-step operations.
   * Use this to show users expected outcomes before committing to a zap transaction.
   *
   * @param request - The zap quote request containing operation parameters and constraints
   * @returns Promise resolving to zap quote with pricing, routing, and feasibility information
   *
   * @example
   * ```typescript
   * const zapQuote = await client.getZapQuote({
   *   srcChainId: 1,
   *   destChainId: 1,
   *   account: '0x...',
   *   srcToken: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
   *   destToken: '0x...',
   *   amount: '1000000',
   *   recipient: '0x...',
   *   slippage: 1
   * });
   *
   * console.log('Expected output:', zapQuote.estimatedOutput);
   * console.log('Route steps:', zapQuote.route);
   * ```
   */
  public async getZapQuote(request: ZapQuoteRequest): Promise<ZapQuoteResponse> {
    if (this.cancelTokenSource) {
      this.cancelTokenSource.cancel('Cancelled due to new request');
    }
    this.cancelTokenSource = Axios.CancelToken.source();
    const route: ZapQuoteResponse = (await fetchZapQuote(request, this.cancelTokenSource.token)).data;
    return route;
  }

  /**
   * Fetches quote data (pricing, routing, and approvals) for bundle operations.
   * Bundle operations support portfolio position actions such as claim fees,
   * harvest, decrease, increase, and reposition.
   *
   * @param request - Bundle quote request containing the actions array
   * @returns Promise resolving to bundle quote response (amountOut, approvalData, path)
   */
  public async getZapBundleQuote(request: ZapBundleRequest): Promise<ZapQuoteResponse> {
    if (this.cancelTokenSource) {
      this.cancelTokenSource.cancel('Cancelled due to new request');
    }
    this.cancelTokenSource = Axios.CancelToken.source();
    const route: ZapQuoteResponse = (await fetchZapBundleQuote(request, this.cancelTokenSource.token)).data;
    return route;
  }

  /**
   * Builds executable transaction data for bundle operations.
   * Use this after fetching a bundle quote.
   *
   * @param request - Bundle build request containing the actions array
   * @returns Promise resolving to bundle build response (steps, path, approvalData)
   */
  public async buildZapBundleTx(request: ZapBundleRequest): Promise<ZapBuildTxnResponse> {
    if (this.cancelTokenSource) {
      this.cancelTokenSource.cancel('Cancelled due to new request');
    }
    this.cancelTokenSource = Axios.CancelToken.source();
    const route: ZapBuildTxnResponse = (await fetchZapBundleBuildTx(request, this.cancelTokenSource.token)).data;
    return route;
  }

  /**
   * Fetches the current execution status of a zap transaction.
   * Zap transactions involve multiple steps and this method provides detailed progress information
   * including which steps have completed and any potential issues encountered.
   *
   * @param request - `chainId` with either `txnHash` or `txnId` to identify the zap transaction
   * @returns Promise resolving to detailed zap transaction status information
   *
   * @example
   * ```typescript
   * const zapStatus = await client.getZapTxnStatus({
   *   chainId: 1,
   *   txnHash: '0x...'
   * });
   *
   * // Or by internal transaction id:
   * const zapStatusByTxnId = await client.getZapTxnStatus({
   *   chainId: 1,
   *   txnId: '0x...'
   * });
   *
   * console.log('Zap status:', zapStatus.status);
   * console.log('Completed steps:', zapStatus.completedSteps);
   * console.log('Current step:', zapStatus.currentStep);
   * ```
   */
  public async getZapTxnStatus(request: ZapStatusRequest): Promise<ZapStatusResponse> {
    const status: ZapStatusResponse = (await fetchZapTxnStatus(request)).data;
    return status;
  }

  /**
   * Fetches all token balances for a specific account on a given blockchain network.
   * This method retrieves the complete portfolio of tokens held by the specified wallet address,
   * including token metadata and current balance amounts for each token.
   *
   * @param chainId - The blockchain network ID to fetch balances from (e.g., 1 for Ethereum, 42161 for Arbitrum)
   * @param account - The wallet address to fetch token balances for
   * @returns Promise resolving to an object where each key is a token contract address and each value contains token balance and metadata (e.g., name, symbol, decimals).
   *
   * @example
   * ```typescript
   * // Get all token balances for a wallet on Base
   * const balances = await client.getBalances(8453, '0x...');
   *
   * // Process the balances
   * Object.entries(balances).forEach(([contractAddress, token]) => {
   *   console.log(`${token.symbol}: ${token.balance}`);
   *   console.log(`Contract: ${contractAddress}`);
   * });
   *
   * // Get specific token balance
   * const usdcBalance = balances['0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'];
   * console.log(`USDC Balance: ${usdcBalance.balance}`);
   * ```
   */
  public async getBalances(chainId: number, account: string): Promise<TokenResponse> {
    const balanceData = await fetchBalances(chainId, account);
    return balanceData.result;
  }

  /**
   * Send batch calls
   * @param params
   * @param params.walletClient - The wallet client
   * @param params.calls - The calls to send
   * @returns Promise resolving to batch call result
   *
   * @example
   * ```typescript
   * const calls  = [{
   *   to: '0x...',
   *   data: '0x...',
   *   value: 0n,
   * }]
   * const result = await client.sendBatchCalls({
   *   walletClient: walletClient,
   *   calls,
   * });
   * ```
   */
  public async sendBatchCalls({ walletClient, calls }: { walletClient: WalletClient; calls: BatchCallParams[] }) {
    return await sendBatchCalls(walletClient, calls);
  }

  /**
   * Fetches user's zap positions across different protocols and pools on a specific blockchain.
   * Positions include active liquidity provision, staking, farming, and other protocol-specific investments.
   *
   * @param request - The positions request containing user account and filtering parameters
   * @returns Promise resolving to user's positions data including values, rewards, and metadata
   *
   * @example
   * ```typescript
   * // Get all positions for a user on Ethereum
   * const positions = await client.getZapPositions({
   *   account: '0x...',
   *   chainId: 1,
   *   provider: 'uniswap'
   * });
   *
   * // Process positions
   * positions.forEach(position => {
   *   console.log(`Protocol: ${position.protocol}`);
   *   console.log(`Value: ${position.totalValue}`);
   *   console.log(`APY: ${position.apy}`);
   * });
   * ```
   */
  public async getZapPositions(request: ZapPositionsRequest): Promise<ZapPositionsResponse> {
    return (await fetchZapPositions(request)).data;
  }

  /**
   * Fetches available liquidity pools and investment opportunities for zap operations.
   * This method returns pools from various protocols where users can provide liquidity,
   * stake tokens, or participate in yield farming strategies.
   *
   * @param request - The pools request containing filtering parameters like chain and provider
   * @returns Promise resolving to available pools with metadata, APY, TVL, and other relevant information
   *
   * @example
   * ```typescript
   * // Get Uniswap pools on Ethereum
   * const pools = await client.getZapPools({
   *   chainId: 1,
   *   provider: 'uniswap',
   *   limit: 50,
   *   offset: 0
   * });
   *
   */
  public async getZapPools(request: ZapPoolsRequest): Promise<ZapPoolsResponse> {
    return (await fetchZapPools(request)).data;
  }

  /**
   * Fetches detailed information about a specific liquidity pool or protocol investment opportunity.
   * This method provides comprehensive data including pool composition, fees, historical performance,
   * and other metrics needed for informed investment decisions.
   *
   * @param request - The pool details request containing pool address, chain, and provider information
   * @returns Promise resolving to detailed pool information including composition, fees, performance metrics
   *
   * @example
   * ```typescript
   * // Get detailed information about a specific Uniswap pool
   * const poolDetails = await client.getZapPoolDetails({
   *   address: '0x...',
   *   chainId: 1,
   *   provider: 'uniswap'
   * });
   *
   * console.log('Pool composition:', poolDetails.tokens);
   * console.log('Current APY:', poolDetails.apy);
   * console.log('Total Value Locked:', poolDetails.tvl);
   * ```
   */
  public async getZapPoolDetails(request: ZapPoolDetailsRequest): Promise<ZapPoolDetails> {
    return (await fetchZapPoolDetails(request)).data;
  }

  /**
   * Fetches configuration information about supported blockchain networks for zap operations.
   *
   * @returns Promise resolving to chain configuration data including supported providers
   *
   * @example
   * ```typescript
   * // Get zap-specific chain configurations
   * const zapChains = await client.getZapChains();
   *
   * // Check which providers are supported on each chain
   * Object.entries(zapChains).forEach(([chainKey, { name, supportedProviders }]) => {
   *   console.log(`Chain ${chainKey} (${name}): ${supportedProviders.join(', ')}`);
   * });
   * ```
   */
  public async getZapChains(): Promise<ZapChains> {
    return (await fetchZapChains()).data;
  }

  /**
   * Fetches configuration information about supported providers for zap operations.
   *
   * @returns Promise resolving to provider configuration data
   *
   * @example
   * ```typescript
   * // Get all zap providers
   * const allProviders = await client.getZapProviders();
   *
   * Object.values(allProviders).forEach((provider) => {
   *   console.log(`Provider: ${provider.name}`);
   * });
   * ```
   */
  public async getZapProviders(): Promise<ZapProviders> {
    return (await fetchZapProviders()).data;
  }

  /**
   * Broadcasts a trade transaction to the blockchain.
   *
   * @param request - The trade transaction request containing source chainId, txnData and txId
   * @returns Promise resolving to the broadcasted transaction Hash in response
   */
  public async broadcastTradeTx(request: BroadcastTxParams): Promise<BroadcastTxResponse> {
    return await broadcastTradeTx(request);
  }

  /**
   * Broadcasts a zap transaction to the blockchain.
   *
   * @param request - The trade transaction request containing source chainId, txnData and txId
   * @returns Promise resolving to the broadcasted transaction Hash in response
   */
  public async broadcastZapTx(request: BroadcastTxParams): Promise<BroadcastTxResponse> {
    try {
      const response = await broadcastZapTx(request);
      if (response.status === TxnStatus.success) {
        return {
          status: TxnStatus.success,
          txnHash: response.data.txnHash,
        };
      }
      throw new Error(response.data?.message || 'Failed to broadcast zap transaction');
    } catch (error) {
      return {
        status: TxnStatus.error,
        message: 'Failed to broadcast zap transaction',
      };
    }
  }
}

export default DZapClient;
