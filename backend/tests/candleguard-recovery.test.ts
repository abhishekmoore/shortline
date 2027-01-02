import { describe, expect, it } from "vitest";
import { applyRealizedPnl, recoveryPlan } from "../src/candleguard/recovery.js";

describe("CANDLEGUARD fixed-risk recovery", () => {
  it("keeps base risk unchanged after a loss and caps the recovery target", () => {
    const plan = recoveryPlan({ outstandingLossUsd: 8 }, 5, 2);
    expect(plan).toEqual({ riskUsd: 5, targetProfitUsd: 10, outstandingLossUsd: 8 });
  });

  it("sets the ordinary target when there is no outstanding loss", () => {
    expect(recoveryPlan({ outstandingLossUsd: 0 }, 5).targetProfitUsd).toBe(5);
  });

  it("carries losses forward and reduces them by realized profits", () => {
    const afterLoss = applyRealizedPnl({ outstandingLossUsd: 0 }, -7);
    expect(afterLoss.outstandingLossUsd).toBe(7);
    const partialRecovery = applyRealizedPnl(afterLoss, 3);
    expect(partialRecovery.outstandingLossUsd).toBe(4);
    expect(applyRealizedPnl(partialRecovery, 10).outstandingLossUsd).toBe(0);
  });

  it("a further loss increases recovery balance, not position risk", () => {
    const state = applyRealizedPnl({ outstandingLossUsd: 7 }, -4);
    expect(state.outstandingLossUsd).toBe(11);
    expect(recoveryPlan(state, 5).riskUsd).toBe(5);
    expect(recoveryPlan(state, 5).targetProfitUsd).toBe(10);
  });

  it("rejects invalid risk, target bounds, and P&L", () => {
    expect(() => recoveryPlan({ outstandingLossUsd: 0 }, 0)).toThrow("BASE_RISK_INVALID");
    expect(() => recoveryPlan({ outstandingLossUsd: -1 }, 5)).toThrow("RECOVERY_LOSS_INVALID");
    expect(() => recoveryPlan({ outstandingLossUsd: 0 }, 5, 0.5)).toThrow("RECOVERY_TARGET_MULTIPLE_INVALID");
    expect(() => applyRealizedPnl({ outstandingLossUsd: 0 }, Number.NaN)).toThrow("REALIZED_PNL_INVALID");
  });
});
