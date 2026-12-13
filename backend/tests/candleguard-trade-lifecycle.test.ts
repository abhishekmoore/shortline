import { afterEach, describe, expect, it } from "vitest";
import fs from "fs";
import { CandleguardStore } from "../src/candleguard/store.js";
import { exitTrigger, transitionTrade, validateTradePlan, TradePlan } from "../src/candleguard/tradeLifecycle.js";

const files: string[] = [];
afterEach(() => { for (const file of files.splice(0)) fs.rmSync(file, { force: true }); });

describe("CANDLEGUARD trade lifecycle", () => {
  const longPlan: TradePlan = {
    symbol: "SOLUSD", direction: "LONG", referenceClose: 100, entryPrice: 101,
    stopPrice: 99, targetPrice: 105, quantity: 2, maxLossUsd: 4,
    targetProfitUsd: 8, clientOrderId: "cg-sol-test-1",
  };

  it("validates SOL long and short protective levels and risk bounds", () => {
    expect(validateTradePlan(longPlan).ok).toBe(true);
    expect(validateTradePlan({ ...longPlan, symbol: "BTCUSD" }).reason).toBe("SYMBOL_NOT_ALLOWED");
    expect(validateTradePlan({ ...longPlan, stopPrice: 100 }).ok).toBe(false);
    expect(validateTradePlan({ ...longPlan, maxLossUsd: 3 }).reason).toBe("MAX_LOSS_EXCEEDED");
    expect(validateTradePlan({ ...longPlan, direction: "SHORT", referenceClose: 100, entryPrice: 99, stopPrice: 101, targetPrice: 95 }).ok).toBe(true);
  });

  it("triggers stop and target in the correct direction", () => {
    expect(exitTrigger(longPlan, 98)).toBe("STOP_LOSS");
    expect(exitTrigger(longPlan, 106)).toBe("TAKE_PROFIT");
    expect(exitTrigger(longPlan, 102)).toBe(null);
    const short = { direction: "SHORT" as const, stopPrice: 101, targetPrice: 95 };
    expect(exitTrigger(short, 102)).toBe("STOP_LOSS");
    expect(exitTrigger(short, 94)).toBe("TAKE_PROFIT");
  });

  it("enforces valid lifecycle transitions and reconciliation lock", () => {
    expect(transitionTrade("SIGNAL_ACCEPTED", "ENTRY_ACK")).toBe("ENTRY_SUBMITTED");
    expect(transitionTrade("ENTRY_SUBMITTED", "ENTRY_FILL")).toBe("OPEN");
    expect(transitionTrade("OPEN", "EXIT_TRIGGER")).toBe("EXIT_SUBMITTED");
    expect(transitionTrade("EXIT_SUBMITTED", "EXIT_FILL")).toBe("CLOSED");
    expect(transitionTrade("OPEN", "OWNERSHIP_LOST")).toBe("RECONCILIATION_REQUIRED");
    expect(() => transitionTrade("CLOSED", "ENTRY_ACK")).toThrow("TRADE_TRANSITION_INVALID");
  });

  it("persists realized P&L across store reopen and deduplicates exchange fills", () => {
    const file = `/tmp/cg-ledger-${Date.now()}.db`;
    files.push(file);
    let store = new CandleguardStore(file);
    const loss = store.recordRealizedFill({ exchangeFillId: "fill-loss-1", cycleId: "cycle-1", realizedPnlUsd: -6, feeUsd: 0.2, occurredAt: "2026-12-13T00:00:00Z" });
    expect(loss.inserted).toBe(true);
    expect(loss.ledger.outstandingLossUsd).toBeCloseTo(6.2);
    store.db.close();
    store = new CandleguardStore(file);
    expect(store.recoveryLedger().outstandingLossUsd).toBeCloseTo(6.2);
    const profit = store.recordRealizedFill({ exchangeFillId: "fill-profit-1", cycleId: "cycle-2", realizedPnlUsd: 4, feeUsd: 0.1, occurredAt: "2026-12-13T00:01:00Z" });
    expect(profit.ledger.outstandingLossUsd).toBeCloseTo(2.3);
    const duplicate = store.recordRealizedFill({ exchangeFillId: "fill-profit-1", cycleId: "cycle-2", realizedPnlUsd: 4, feeUsd: 0.1, occurredAt: "2026-12-13T00:01:00Z" });
    expect(duplicate.inserted).toBe(false);
    expect(duplicate.ledger.outstandingLossUsd).toBeCloseTo(2.3);
    store.db.close();
  });
});
