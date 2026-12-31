import axios from 'axios';
import { suiNativeToken } from '../../constants/address';

// Sui full nodes no longer serve JSON-RPC; GraphQL is the remaining HTTP+JSON interface
const SUI_GRAPHQL_URL = 'https://graphql.mainnet.sui.io/graphql';
const SUI_GRAPHQL_TIMEOUT_MS = 5_000;

export const querySuiGraphql = async <T>(query: string, variables: Record<string, unknown>): Promise<T | undefined> => {
  const response = await axios.post(SUI_GRAPHQL_URL, { query, variables }, { timeout: SUI_GRAPHQL_TIMEOUT_MS });
  if (response.status !== 200 || response.data?.errors) {
    return undefined;
  }
  return response.data?.data as T | undefined;
};

// a coin type can have other coin types in it, e.g. 0xc::lp::LP<0x2::sui::SUI>
const padCoinType = (coinType: string): string =>
  coinType.replace(/\b0x([0-9a-f]{1,64})(?=::)/gi, (_, address: string) => `0x${address.toLowerCase().padStart(64, '0')}`);

const suiNativePadded = padCoinType(suiNativeToken);

/**
 * One spelling per coin, for comparing coin types: GraphQL pads the package address, while a token
 * list can leave out its leading zeros. SUI itself is always `0x2::sui::SUI`. Any other string is returned as given.
 */
export const toCanonicalCoinType = (coinType: string): string => {
  const padded = padCoinType(coinType);
  return padded === suiNativePadded ? suiNativeToken : padded;
};
