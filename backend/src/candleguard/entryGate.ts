// Single authoritative entry-permission decision for CANDLEGUARD.
//
// Every code path that reports or relies on "entries are allowed" MUST go through
// entryPermission(). The function is pure and fail-closed: each requirement has to be
// positively proven (strict === comparisons); a missing, null, undefined, mistyped or
// unknown value counts as "not satisfied", and any exception while evaluating the gate
// results in a blocked decision.

export type EntryBlocker =
  | "ENGINE_NOT_RUNNING"
  | "SCANNER_NOT_RUNNING"
  | "ACCOUNT_UNVERIFIED"
  | "RECONCILIATION_NOT_OK"
  | "HEDGE_MODE_UNVERIFIED"
  | "MARKET_DATA_NOT_FRESH"
  | "SCAN_NOT_RECENT"
  | "LIVE_ORDERS_DISABLED"
  | "GATE_ERROR";

export interface EntryGateInput {
  state: unknown;
  scannerRunning: unknown;
  accountVerified: unknown;
  hedgeVerified: unknown;
  reconciliation: unknown;
  marketFresh: unknown;
  marketDataState: unknown;
  lastPollAt: unknown; // ISO timestamp of the last completed scan
  latestCandleAt: unknown; // ISO timestamp of the latest finalized market candle
  nowMs: number;
  liveOrders: unknown;
}

export interface EntryDecision {
  allowed: boolean;
  blockers: EntryBlocker[];
}

// The scanner polls every 15s. If no scan has completed for this long the freshness verdict is
// stale by definition (a hung or crashed scan loop must not leave entries enabled).
export const MAX_SCAN_AGE_MS = 90_000;
export const MAX_CANDLE_AGE_MS = 120_000;

export function entryPermission(input: EntryGateInput): EntryDecision {
  try {
    const blockers: EntryBlocker[] = [];
    if (input.state !== "RUNNING") blockers.push("ENGINE_NOT_RUNNING");
    if (input.scannerRunning !== true) blockers.push("SCANNER_NOT_RUNNING");
    if (input.accountVerified !== true) blockers.push("ACCOUNT_UNVERIFIED");
    if (input.reconciliation !== "OK") blockers.push("RECONCILIATION_NOT_OK");
    if (input.hedgeVerified !== true) blockers.push("HEDGE_MODE_UNVERIFIED");
    const candleAt = typeof input.latestCandleAt === "string" ? Date.parse(input.latestCandleAt) : NaN;
    const candleAge = input.nowMs - candleAt;
    const acceptableState = input.marketDataState === "FRESH" || input.marketDataState === "NO_NEW_CANDLE";
    if (
      input.marketFresh !== true ||
      !acceptableState ||
      !Number.isFinite(candleAge) ||
      candleAge < 0 ||
      candleAge > MAX_CANDLE_AGE_MS
    ) blockers.push("MARKET_DATA_NOT_FRESH");
    const polledAt = typeof input.lastPollAt === "string" ? Date.parse(input.lastPollAt) : NaN;
    const age = input.nowMs - polledAt;
    if (!Number.isFinite(age) || age < 0 || age > MAX_SCAN_AGE_MS) blockers.push("SCAN_NOT_RECENT");
    if (input.liveOrders !== true) blockers.push("LIVE_ORDERS_DISABLED");
    return { allowed: blockers.length === 0, blockers };
  } catch {
    return { allowed: false, blockers: ["GATE_ERROR"] };
  }
}
