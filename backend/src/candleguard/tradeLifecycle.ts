export type TradeDirection = "LONG" | "SHORT";
export type TradeState = "SIGNAL_ACCEPTED" | "ENTRY_SUBMITTED" | "OPEN" | "EXIT_SUBMITTED" | "CLOSED" | "FAILED" | "RECONCILIATION_REQUIRED";

export interface TradePlan {
  symbol: "SOLUSD";
  direction: TradeDirection;
  referenceClose: number;
  entryPrice: number;
  stopPrice: number;
  targetPrice: number;
  quantity: number;
  maxLossUsd: number;
  targetProfitUsd: number;
  clientOrderId: string;
}

/**
 * Pure trade-plan validator. Quantity and price precision must be sourced from the
 * live product metadata before this plan can be submitted to an exchange.
 */
export function validateTradePlan(plan: TradePlan): { ok: boolean; reason: string } {
  if (plan.symbol !== "SOLUSD") return { ok: false, reason: "SYMBOL_NOT_ALLOWED" };
  if (![plan.referenceClose, plan.entryPrice, plan.stopPrice, plan.targetPrice, plan.quantity, plan.maxLossUsd, plan.targetProfitUsd].every(Number.isFinite)) {
    return { ok: false, reason: "TRADE_PLAN_NON_FINITE" };
  }
  if (plan.entryPrice <= 0 || plan.referenceClose <= 0 || plan.quantity <= 0 || plan.maxLossUsd <= 0 || plan.targetProfitUsd <= 0) {
    return { ok: false, reason: "TRADE_PLAN_NON_POSITIVE" };
  }
  if (plan.direction === "LONG" && !(plan.stopPrice < plan.referenceClose && plan.referenceClose < plan.entryPrice && plan.targetPrice > plan.entryPrice)) {
    return { ok: false, reason: "LONG_LEVELS_INVALID" };
  }
  if (plan.direction === "SHORT" && !(plan.targetPrice < plan.entryPrice && plan.entryPrice < plan.referenceClose && plan.referenceClose < plan.stopPrice)) {
    return { ok: false, reason: "SHORT_LEVELS_INVALID" };
  }
  if (!/^[a-zA-Z0-9_-]{1,32}$/.test(plan.clientOrderId)) return { ok: false, reason: "CLIENT_ORDER_ID_INVALID" };
  const stopRisk = Math.abs(plan.entryPrice - plan.stopPrice) * plan.quantity;
  const targetReward = Math.abs(plan.targetPrice - plan.entryPrice) * plan.quantity;
  if (stopRisk > plan.maxLossUsd + 1e-9) return { ok: false, reason: "MAX_LOSS_EXCEEDED" };
  if (targetReward + 1e-9 < plan.targetProfitUsd) return { ok: false, reason: "TARGET_BELOW_REQUIRED_REWARD" };
  return { ok: true, reason: "TRADE_PLAN_VALID" };
}

export function transitionTrade(state: TradeState, event: "ENTRY_ACK" | "ENTRY_FILL" | "EXIT_TRIGGER" | "EXIT_FILL" | "ORDER_REJECTED" | "OWNERSHIP_LOST"): TradeState {
  const transitions: Record<TradeState, Partial<Record<typeof event, TradeState>>> = {
    SIGNAL_ACCEPTED: { ENTRY_ACK: "ENTRY_SUBMITTED", ORDER_REJECTED: "FAILED", OWNERSHIP_LOST: "RECONCILIATION_REQUIRED" },
    ENTRY_SUBMITTED: { ENTRY_FILL: "OPEN", ORDER_REJECTED: "FAILED", OWNERSHIP_LOST: "RECONCILIATION_REQUIRED" },
    OPEN: { EXIT_TRIGGER: "EXIT_SUBMITTED", OWNERSHIP_LOST: "RECONCILIATION_REQUIRED" },
    EXIT_SUBMITTED: { EXIT_FILL: "CLOSED", OWNERSHIP_LOST: "RECONCILIATION_REQUIRED" },
    CLOSED: {},
    FAILED: {},
    RECONCILIATION_REQUIRED: {},
  };
  const next = transitions[state][event];
  if (!next) throw new Error("TRADE_TRANSITION_INVALID");
  return next;
}

/** Close triggers are deterministic and direction-aware; callers must submit reduce-only exits. */
export function exitTrigger(plan: Pick<TradePlan, "direction" | "stopPrice" | "targetPrice">, markPrice: number): "STOP_LOSS" | "TAKE_PROFIT" | null {
  if (!Number.isFinite(markPrice) || markPrice <= 0) return null;
  if (plan.direction === "LONG") {
    if (markPrice <= plan.stopPrice) return "STOP_LOSS";
    if (markPrice >= plan.targetPrice) return "TAKE_PROFIT";
  } else {
    if (markPrice >= plan.stopPrice) return "STOP_LOSS";
    if (markPrice <= plan.targetPrice) return "TAKE_PROFIT";
  }
  return null;
}
