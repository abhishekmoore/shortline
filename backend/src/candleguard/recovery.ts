export interface RecoveryState {
  /** Realized losses not yet offset by subsequent realized profits, in USD. */
  outstandingLossUsd: number;
}

export interface RecoveryPlan {
  /** Keep this constant across normal and recovery trades; never martingale. */
  riskUsd: number;
  /** Recovery target is capped at maxTargetMultiple * riskUsd. */
  targetProfitUsd: number;
  outstandingLossUsd: number;
}

/**
 * Build a bounded recovery plan. A loss is carried forward; it never increases
 * the next trade's risk. Profits reduce the outstanding loss dollar-for-dollar.
 */
export function recoveryPlan(
  state: RecoveryState,
  baseRiskUsd: number,
  maxTargetMultiple = 2,
): RecoveryPlan {
  if (!Number.isFinite(state.outstandingLossUsd) || state.outstandingLossUsd < 0) {
    throw new Error("RECOVERY_LOSS_INVALID");
  }
  if (!Number.isFinite(baseRiskUsd) || baseRiskUsd <= 0) {
    throw new Error("BASE_RISK_INVALID");
  }
  if (!Number.isFinite(maxTargetMultiple) || maxTargetMultiple < 1) {
    throw new Error("RECOVERY_TARGET_MULTIPLE_INVALID");
  }
  return {
    riskUsd: baseRiskUsd,
    targetProfitUsd: Math.min(
      state.outstandingLossUsd + baseRiskUsd,
      baseRiskUsd * maxTargetMultiple,
    ),
    outstandingLossUsd: state.outstandingLossUsd,
  };
}

/** Apply a closed trade's realized P&L to the recovery ledger. */
export function applyRealizedPnl(state: RecoveryState, realizedPnlUsd: number): RecoveryState {
  if (!Number.isFinite(state.outstandingLossUsd) || state.outstandingLossUsd < 0) {
    throw new Error("RECOVERY_LOSS_INVALID");
  }
  if (!Number.isFinite(realizedPnlUsd)) throw new Error("REALIZED_PNL_INVALID");
  return {
    outstandingLossUsd: Math.max(0, state.outstandingLossUsd - realizedPnlUsd),
  };
}
