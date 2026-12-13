import { describe, expect, it } from "vitest";
import { heikinAshi, confirmBodyExpansion } from "../src/candleguard/heikinAshi.js";

function ha(open: number, close: number, finalized = true) {
  return { time: 1, open, close, high: Math.max(open, close), low: Math.min(open, close), bodyRatio: 1, direction: close > open ? "LONG" as const : close < open ? "SHORT" as const : "SKIP" as const, finalized };
}

describe("CANDLEGUARD Heikin Ashi body expansion filter", () => {
  it("accepts a green candle when its body is at least 10% larger", () => {
    expect(confirmBodyExpansion(ha(10, 12.2), ha(10, 12)).direction).toBe("LONG");
  });
  it("accepts a red candle when its body is at least 10% larger", () => {
    expect(confirmBodyExpansion(ha(12.2, 10), ha(12, 10)).direction).toBe("SHORT");
  });
  it("skips same-size or smaller bodies", () => {
    expect(confirmBodyExpansion(ha(10, 11.9), ha(10, 12)).reason).toBe("BODY_NOT_EXPANDED");
    expect(confirmBodyExpansion(ha(10, 12), ha(10, 12)).direction).toBe("SKIP");
  });
  it("skips when the previous candle is unavailable or unfinished", () => {
    expect(confirmBodyExpansion(ha(10, 13), undefined).reason).toBe("INSUFFICIENT_HISTORY");
    expect(confirmBodyExpansion(ha(10, 13), ha(10, 12, false)).direction).toBe("SKIP");
  });
  it("uses Heikin Ashi body values rather than raw candle ranges", () => {
    const values = heikinAshi([
      { time: 60, open: 100, high: 104, low: 99, close: 103 },
      { time: 120, open: 103, high: 110, low: 102, close: 109 },
    ]);
    const result = confirmBodyExpansion(values[1], values[0]);
    expect(result.currentBody).toBeCloseTo(Math.abs(values[1].close - values[1].open));
    expect(result.previousBody).toBeCloseTo(Math.abs(values[0].close - values[0].open));
  });
});
