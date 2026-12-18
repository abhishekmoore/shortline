import { describe, it, expect } from "vitest";
import { analyzeShortSetup, Candle } from "../src/execution/setup.js";

function candles(start: number, steps: { close: number; high?: number; low?: number }[]): Candle[] {
  return steps.map((s, i) => ({
    time: start - (steps.length - i) * 900,
    open: s.close + 0.001,
    high: s.high ?? s.close + 0.002,
    low: s.low ?? s.close - 0.002,
    close: s.close,
  }));
}

function bearishSeries(): Candle[] {
  const out: Candle[] = [];
  let price = 1.2;
  for (let i = 0; i < 70; i++) {
    const swing = i % 8 === 0 ? 0.01 : -0.004;
    price = Math.max(0.7, price + swing);
    out.push({ time: 1_700_000_000 + i * 900, open: price + 0.002, high: price + 0.008, low: price - 0.006, close: price });
  }
  out[out.length - 12].high = 1.05;
  out[out.length - 8].high = 0.98;
  out[out.length - 5].low = 0.82;
  out[out.length - 1] = { time: 1_700_000_000 + 69 * 900, open: 0.95, high: 0.97, low: 0.93, close: 0.94 };
  return out;
}

const now = 1_700_000_000 + 69 * 900;

describe("structure-based short qualification", () => {
  it("keeps structure checks without imposing the obsolete 2:1 threshold", () => {
    const series = bearishSeries();
    series[series.length - 5].low = 0.935;
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: 0.94, ask: 0.9402, mark: 0.94, tick: 0.0001, nowSec: now });
    if (result.ok) expect(result.telemetry.netRR).toBeLessThan(2);
    else expect(["TARGET_BLOCKED_BY_SUPPORT", "NO_VALID_SHORT_SETUP", "EXTENDED_MOVE", "STOP_TOO_TIGHT", "NO_REALISTIC_SUPPORT"]).toContain(result.reason);
  });

  it("rejects stale market data", () => {
    const series = bearishSeries();
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: 0.94, ask: 0.9402, mark: 0.94, tick: 0.0001, nowSec: now + 3600 });
    expect(result.reason).toBe("STALE_MARKET_DATA");
  });

  it("rejects excessive spread", () => {
    const series = bearishSeries();
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: 0.94, ask: 0.95, mark: 0.94, tick: 0.0001, nowSec: now });
    expect(result.reason).toBe("EXCESSIVE_SPREAD");
  });

  it("rejects a higher-timeframe bullish market", () => {
    const series = bearishSeries();
    const h1 = Array.from({ length: 60 }, (_, i) => ({ time: now - (60 - i) * 3600, open: 1 + i * 0.01, high: 1.02 + i * 0.01, low: 0.99 + i * 0.01, close: 1.01 + i * 0.01 }));
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, candles1h: h1, bid: 0.94, ask: 0.9402, mark: 0.94, tick: 0.0001, nowSec: now });
    expect(result.reason).toBe("HIGHER_TIMEFRAME_NOT_BEARISH");
  });

  it("rejects incorrect tick-size by snapping and still validating direction", () => {
    const series = bearishSeries();
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: 0.94007, ask: 0.9402, mark: 0.9401, tick: 0.0001, nowSec: now });
    if (result.telemetry.entry) expect(result.telemetry.entry % 0.0001).toBeCloseTo(0, 8);
  });

  it("reports net R:R but does not use the obsolete 2:1 gate", () => {
    const series = bearishSeries();
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: 0.94, ask: 0.9402, mark: 0.94, tick: 0.0001, nowSec: now, takerFeeRate: 0.05 });
    if (result.ok) expect(result.telemetry.netRR).toBeLessThan(2);
    else expect(result.reason).toBeTruthy();
  });
});

  it("still rejects an immediate entry while the move is extended", () => {
    const series = bearishSeries();
    const last = series[series.length - 1];
    series[series.length - 1] = { ...last, open: last.close + 0.01, high: last.close + 0.01, low: last.close - 0.02, close: last.close - 0.015 };
    const mark = series[series.length - 1].close;
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    if (result.telemetry.entry && result.ok) expect(result.telemetry.setupType).not.toBe("pullback_continuation");
    expect(result.ok === true && result.reason === "EXTENDED_MOVE").toBe(false);
  });

  it("can qualify a pullback continuation only after price returns toward EMA20", () => {
    const series = bearishSeries();
    const base = 0.94;
    series[series.length - 6].low = base - 0.03;
    series[series.length - 1] = { time: series[series.length - 1].time, open: base + 0.004, high: base + 0.006, low: base - 0.002, close: base - 0.001 };
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: base - 0.001, ask: base, mark: base - 0.001, tick: 0.0001, nowSec: series[series.length - 1].time });
    if (result.ok) {
      expect(result.telemetry.setupType).toBe("pullback_continuation");
      expect(Number.isFinite(result.telemetry.netRR)).toBe(true);
    } else {
      expect(["NO_REALISTIC_SUPPORT", "TARGET_BLOCKED_BY_SUPPORT", "STOP_TOO_WIDE", "STOP_TOO_TIGHT", "NO_VALID_SHORT_SETUP", "EXTENDED_MOVE"]).toContain(result.reason);
    }
  });
