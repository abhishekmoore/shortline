import { describe, it, expect } from "vitest";
import { ema } from "../src/indicators.js";
import { scannerEmaValues } from "../src/agents/scanner.js";

describe("scanner EMA calculations", () => {
  it("calculates EMA20 and EMA50 with their respective periods", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + i * i * 0.03 + (i % 3));
    const actual = scannerEmaValues(closes);

    expect(actual.ema20).toBeCloseTo(ema(closes, 20).at(-1)!, 10);
    expect(actual.ema50).toBeCloseTo(ema(closes, 50).at(-1)!, 10);
    expect(actual.ema50).not.toBeCloseTo(ema(closes, 20).at(-1)!, 6);
  });

  it("does not produce EMA50 with fewer than 50 candles", () => {
    const closes = Array.from({ length: 49 }, (_, i) => 100 + i);
    expect(scannerEmaValues(closes).ema50).toBeUndefined();
  });
});
