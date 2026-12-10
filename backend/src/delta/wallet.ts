export interface WalletEntry {
  asset_symbol?: string;
  asset?: { symbol?: string };
  available_balance?: string | number;
  balance?: string | number;
  blocked_margin?: string | number;
  order_margin?: string | number;
  position_margin?: string | number;
  commission?: string | number;
}

export interface FuturesWalletSummary {
  asset: string;
  balance: number | null;
  availableBalance: number | null;
  blockedMargin: number | null;
  orderMargin: number | null;
  positionMargin: number | null;
  commission: number | null;
  source: "usd" | "missing";
}

function num(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = typeof value === "number" ? value : parseFloat(String(value));
  return Number.isFinite(n) ? n : null;
}

function symbolOf(entry: WalletEntry): string {
  return String(entry.asset_symbol || entry.asset?.symbol || "").toUpperCase();
}

/**
 * Select the USD futures wallet used for margin.
 * Never assumes the first array entry is the futures wallet.
 * Returns null fields when the USD wallet is missing.
 */
export function selectFuturesWallet(balances: unknown): FuturesWalletSummary {
  const list = Array.isArray(balances) ? (balances as WalletEntry[]) : [];
  const usd = list.filter((w) => symbolOf(w) === "USD");

  if (usd.length === 0) {
    return {
      asset: "USD",
      balance: null,
      availableBalance: null,
      blockedMargin: null,
      orderMargin: null,
      positionMargin: null,
      commission: null,
      source: "missing",
    };
  }

  const chosen = usd.reduce((best, cur) => {
    const bestAvail = num(best.available_balance) ?? -1;
    const curAvail = num(cur.available_balance) ?? -1;
    return curAvail > bestAvail ? cur : best;
  });

  return {
    asset: "USD",
    balance: num(chosen.balance),
    availableBalance: num(chosen.available_balance),
    blockedMargin: num(chosen.blocked_margin),
    orderMargin: num(chosen.order_margin),
    positionMargin: num(chosen.position_margin),
    commission: num(chosen.commission),
    source: "usd",
  };
}
