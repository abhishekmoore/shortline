import { describe, it, expect } from "vitest";
import { RiskEngine } from "../src/risk/engine.js";
import { ema, rsi } from "../src/indicators.js";

describe("RiskEngine", () => {
  const engine = new RiskEngine();

  it("approves a valid short candidate", () => {
    const d = engine.approve({
      symbol: "SOLUSD",
      productId: 123,
      side: "SHORT",
      leverage: 3,
      allocatedMargin: 20,
      availableBalance: 2000,
      openPositionCount: 0,
      hasValidSL: true,
      hasValidTP: true,
      spreadBps: 15,
      volume24h: 50000,
      dataFresh: true,
      productValid: true,
    });
    expect(d.approved).toBe(true);
    expect(d.code).toBe("APPROVED");
  });

  it("rejects excluded symbol", () => {
    const d = engine.approve({
      symbol: "BTCUSD",
      productId: 27,
      side: "SHORT",
      leverage: 3,
      allocatedMargin: 20,
      availableBalance: 2000,
      openPositionCount: 0,
      hasValidSL: true,
      hasValidTP: true,
      spreadBps: 5,
      volume24h: 1000000,
      dataFresh: true,
      productValid: true,
    });
    expect(d.approved).toBe(false);
    expect(d.reasons).toContain("SYMBOL_EXCLUDED");
  });

  it("rejects when margin exceeds 2%", () => {
    const d = engine.approve({
      symbol: "SOLUSD",
      productId: 123,
      side: "SHORT",
      leverage: 3,
      allocatedMargin: 50,
      availableBalance: 1000,
      openPositionCount: 0,
      hasValidSL: true,
      hasValidTP: true,
      spreadBps: 10,
      volume24h: 50000,
      dataFresh: true,
      productValid: true,
    });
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
