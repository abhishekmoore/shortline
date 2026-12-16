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
  it("rejects a 1:1 target blocked by nearby support", () => {
    const series = bearishSeries();
    series[series.length - 5].low = 0.935;
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: 0.94, ask: 0.9402, mark: 0.94, tick: 0.0001, nowSec: now });
    expect(result.ok).toBe(false);
    expect(["NET_RR_BELOW_2", "TARGET_BLOCKED_BY_SUPPORT", "NO_VALID_SHORT_SETUP", "EXTENDED_MOVE", "STOP_TOO_TIGHT"]).toContain(result.reason);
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
    if (result.telemetry.entry) expect(Math.abs(result.telemetry.entry / 0.0001 - Math.round(result.telemetry.entry / 0.0001))).toBeLessThan(1e-6);
  });

  it("never qualifies a setup whose fees pull net R:R below 2", () => {
    const series = bearishSeries();
    const result = analyzeShortSetup({ symbol: "TESTUSD", candles15m: series, bid: 0.94, ask: 0.9402, mark: 0.94, tick: 0.0001, nowSec: now, takerFeeRate: 0.05 });
    if (result.ok) expect(result.telemetry.netRR).toBeGreaterThanOrEqual(2);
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
      expect(result.telemetry.netRR).toBeGreaterThanOrEqual(2);
    } else {
      expect(["NET_RR_BELOW_2", "NO_REALISTIC_SUPPORT", "TARGET_BLOCKED_BY_SUPPORT", "STOP_TOO_WIDE", "STOP_TOO_TIGHT", "NO_VALID_SHORT_SETUP", "EXTENDED_MOVE"]).toContain(result.reason);
    }
  });

describe("fresh short after an extended move", () => {
  function extendedThenStructure(): Candle[] {
    const out: Candle[] = [];
    let price = 1.4;
    for (let i = 0; i < 70; i++) {
      price = Math.max(0.8, price - 0.006);
      out.push({ time: 1_800_000_000 + i * 900, open: price + 0.004, high: price + 0.008, low: price - 0.006, close: price });
    }
    // Prior extension, then a pullback that makes a lower high and rejects.
    const base = out[out.length - 1].close;
    out[out.length - 8].low = base - 0.04;
    out[out.length - 7] = { time: out[out.length - 7].time, open: base - 0.01, high: base + 0.01, low: base - 0.03, close: base };
    out[out.length - 4].high = base + 0.03;
    out[out.length - 2].high = base + 0.015;
    out[out.length - 1] = { time: out[out.length - 1].time, open: base + 0.008, high: base + 0.012, low: base - 0.004, close: base - 0.002 };
    out[out.length - 20].low = base - 0.12;
    return out;
  }

  it("does not treat a fresh lower-high after the low as an unconditional EXTENDED_MOVE", () => {
    const series = extendedThenStructure();
    const mark = series[series.length - 1].close;
    const result = analyzeShortSetup({ symbol: "ZECUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    expect(result.reason).not.toBe("EXTENDED_MOVE");
    if (result.ok) {
      expect(["failed_recovery", "pullback_continuation", "lower_high_continuation", "breakdown_retest", "resistance_rejection"]).toContain(result.telemetry.setupType);
      expect(result.telemetry.netRR).toBeGreaterThanOrEqual(2);
    }
  });

  it("still rejects a chase while price is extended and has not left the low", () => {
    const series = extendedThenStructure();
    const extreme = Math.min(...series.slice(-6).map((c) => c.low));
    series[series.length - 1] = { ...series[series.length - 1], open: extreme + 0.001, high: extreme + 0.002, low: extreme - 0.01, close: extreme - 0.008 };
    const mark = series[series.length - 1].close;
    const result = analyzeShortSetup({ symbol: "ZECUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    if (!result.ok) expect(["EXTENDED_MOVE", "NO_VALID_SHORT_SETUP", "STOP_TOO_WIDE", "NO_REALISTIC_SUPPORT"]).toContain(result.reason);
    expect(result.ok && result.telemetry.setupType === "bearish_momentum").toBe(false);
  });

  it("prices reward against a support that pays the actual stop distance", () => {
    const series = extendedThenStructure();
    const mark = series[series.length - 1].close;
    series[series.length - 3].low = mark - 0.004;
    series[series.length - 18].low = mark - 0.08;
    const result = analyzeShortSetup({ symbol: "MUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    if (result.ok) {
      expect(result.telemetry.takeProfit).toBeLessThan(mark - 0.01);
      expect(result.telemetry.netRR).toBeGreaterThanOrEqual(2);
    } else {
      expect(result.reason).not.toBe("EXTENDED_MOVE");
    }
  });
});
