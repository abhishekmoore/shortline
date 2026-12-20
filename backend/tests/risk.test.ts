import { describe, it, expect } from "vitest";
import { RiskEngine } from "../src/risk/engine.js";
import { ema, rsi } from "../src/indicators.js";

describe("RiskEngine", () => {
  const engine = new RiskEngine();
  const valid = {
    symbol: "SOLUSD", productId: 123, side: "SHORT" as const, leverage: 3,
    allocatedMargin: 20, availableBalance: 2000, equity: 2000, estimatedRisk: 10,
    openPositionCount: 0, hasValidSL: true, hasValidTP: true, spreadBps: 15,
    volume24h: 50000, dataFresh: true, productValid: true,
  };

  it("approves a valid short candidate within the 1% risk ceiling", () => {
    const d = engine.approve(valid);
    expect(d.approved).toBe(true);
    expect(d.code).toBe("APPROVED");
  });

  it("rejects a candidate exceeding the 1% per-trade risk ceiling", () => {
    const d = engine.approve({ ...valid, equity: 91, estimatedRisk: 0.92 });
    expect(d.approved).toBe(false);
    expect(d.reasons).toContain("PER_TRADE_RISK_LIMIT_EXCEEDED");
  });

  it("rejects excluded symbol", () => {
    const d = engine.approve({ ...valid, symbol: "BTCUSD" });
    expect(d.approved).toBe(false);
    expect(d.reasons).toContain("SYMBOL_EXCLUDED");
  });

  it("rejects when margin exceeds cap", () => {
    const d = engine.approve({ ...valid, availableBalance: 1000, allocatedMargin: 60 });
    expect(d.approved).toBe(false);
    expect(d.reasons).toContain("MARGIN_ALLOCATION_EXCEEDED");
  });
});

describe("Indicators", () => {
  it("calculates EMA", () => {
    const values = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    const result = ema(values, 5);
    expect(result.length).toBeGreaterThan(0);
    expect(result.at(-1)).toBeGreaterThan(5);
  });

  it("calculates RSI", () => {
    const values = Array.from({ length: 30 }, (_, i) => 100 + i * 0.5);
    const result = rsi(values, 14);
    expect(result.length).toBeGreaterThan(0);
    expect(result.at(-1)).toBeGreaterThan(50);
  });
});
