import { suiNativeToken } from '../../constants/address';
import { DecodeTransactionParameters, DecodeTransactionReturnType, TokenAmount } from '../../types/decoder';
import { querySuiGraphql, toCanonicalCoinType } from '../sui/graphql';

type SuiBalanceChange = { amount: string; coinType: string | null; address: string | null };

type SuiTransactionQuery = {
  transaction: {
    sender: { address: string } | null;
    gasInput: { gasSponsor: { address: string } | null } | null;
    effects: {
      gasEffects: { gasSummary: { computationCost: string | number; storageCost: string | number; storageRebate: string | number } | null } | null;
      balanceChangesJson: SuiBalanceChange[] | null;
    } | null;
  } | null;
};

// balanceChangesJson returns every change at once: the typed `balanceChanges` connection is a
// paginated one (20 by default, 50 at most), and the sender's own change can sit past that cut
const TRANSACTION_QUERY = `query ($digest: String!) {
  transaction(digest: $digest) {
    sender { address }
    gasInput { gasSponsor { address } }
    effects {
      gasEffects { gasSummary { computationCost storageCost storageRebate } }
      balanceChangesJson
    }
  }
}`;

// the graphql server indexes a transaction about a second after the client saw it confirmed
const SUI_TX_LOOKUP_ATTEMPTS = 5;
const SUI_TX_LOOKUP_BASE_DELAY_MS = 500;

const getTransaction = async (txHash: string, attempt = 1): Promise<SuiTransactionQuery['transaction'] | undefined> => {
  const data = await querySuiGraphql<SuiTransactionQuery>(TRANSACTION_QUERY, { digest: txHash });
  if (data?.transaction !== null) {
    return data?.transaction;
  }
  if (attempt >= SUI_TX_LOOKUP_ATTEMPTS) {
    throw new Error(`transaction ${txHash} not found after ${attempt} attempts`);
  }
  await new Promise((resolve) => setTimeout(resolve, SUI_TX_LOOKUP_BASE_DELAY_MS * 2 ** (attempt - 1)));
  return getTransaction(txHash, attempt + 1);
};

export const decodeSuivmTransaction = async ({ txHash }: DecodeTransactionParameters): DecodeTransactionReturnType => {
  const transaction = await getTransaction(txHash);
  const sender = transaction?.sender?.address;
  const balanceChanges = transaction?.effects?.balanceChangesJson;
  const gasUsed = transaction?.effects?.gasEffects?.gasSummary;
  const gasPayer = transaction?.gasInput?.gasSponsor?.address;
  // without the gas and its payer, the sender's SUI balance change can't be told apart from the trade
  if (!sender || !balanceChanges || !gasUsed || !gasPayer) {
    return undefined;
  }
  // a change that can't be attributed may be the sender's
  if (balanceChanges.some((change) => !change.coinType || !change.address)) {
    return undefined;
  }

  // the sender's SUI balance change is net of the gas it paid, which was not traded. a sponsored
  // transaction's gas is paid by its sponsor, so the sender's balance change is the trade alone
  const gasCost = gasPayer === sender ? BigInt(gasUsed.computationCost) + BigInt(gasUsed.storageCost) - BigInt(gasUsed.storageRebate) : BigInt(0);

  const sent: TokenAmount[] = [];
  const received: TokenAmount[] = [];
  balanceChanges.forEach((change) => {
    if (!change.coinType || change.address !== sender) return;

    const token = toCanonicalCoinType(change.coinType);
    const amount = BigInt(change.amount) + (token === suiNativeToken ? gasCost : BigInt(0));
    if (amount < BigInt(0)) {
      sent.push({ token, amount: -amount });
    } else if (amount > BigInt(0)) {
      received.push({ token, amount });
    }
  });

  if (sent.length === 0 && received.length === 0) {
    return undefined;
  }
  return { sent, received };
};
