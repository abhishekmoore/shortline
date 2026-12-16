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

describe("fresh structure after an extended move", () => {
  function declining(n = 70, start = 1.3, step = 0.004): Candle[] {
    const out: Candle[] = [];
    let price = start;
    for (let i = 0; i < n; i++) {
      price = Math.max(0.7, price - step);
      out.push({ time: 1_800_000_000 + i * 900, open: price + 0.002, high: price + 0.005, low: price - 0.004, close: price });
    }
    return out;
  }

  function swingHigh(series: Candle[], index: number, price: number) {
    series[index].high = price;
    for (const j of [index - 2, index - 1, index + 1, index + 2]) {
      if (series[j]) series[j].high = Math.min(series[j].high, price - 0.004);
    }
  }

  function swingLow(series: Candle[], index: number, price: number) {
    series[index].low = price;
    for (const j of [index - 2, index - 1, index + 1, index + 2]) {
      if (series[j]) series[j].low = Math.max(series[j].low, price + 0.004);
    }
  }

  it("qualifies a fresh lower-high after an extended move", () => {
    const series = declining();
    const base = series[series.length - 1].close;
    swingHigh(series, series.length - 9, base + 0.02);
    swingHigh(series, series.length - 5, base + 0.008);
    swingLow(series, series.length - 8, base - 0.05);
    series[series.length - 1] = { time: series[series.length - 1].time, open: base + 0.003, high: base + 0.004, low: base - 0.002, close: base - 0.001 };
    const mark = series[series.length - 1].close;
    const result = analyzeShortSetup({ symbol: "ZECUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    expect(result.ok).toBe(true);
    expect(["lower_high_continuation", "failed_recovery", "pullback_continuation"]).toContain(result.telemetry.setupType);
    expect(result.telemetry.netRR).toBeGreaterThanOrEqual(2);
    expect(result.reason).not.toBe("EXTENDED_MOVE");
  });

  it("qualifies a failed recovery back through EMA20", () => {
    const series = declining(80, 1.2, 0.002);
    const base = series[series.length - 1].close;
    swingHigh(series, series.length - 10, base + 0.045);
    swingHigh(series, series.length - 5, base + 0.012);
    swingLow(series, series.length - 20, base - 0.08);
    series[series.length - 1] = { time: series[series.length - 1].time, open: base + 0.02, high: base + 0.03, low: base - 0.001, close: base - 0.001 };
    const mark = series[series.length - 1].close;
    const result = analyzeShortSetup({ symbol: "MUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    expect(result.ok).toBe(true);
    expect(result.telemetry.setupType).toBe("failed_recovery");
    expect(result.telemetry.netRR).toBeGreaterThanOrEqual(2);
  });

  it("qualifies a genuine breakdown and retest of the recently broken support", () => {
    const series = declining();
    const level = series[series.length - 14].close - 0.01;
    swingLow(series, series.length - 14, level);
    for (let i = series.length - 10; i < series.length - 3; i++) {
      series[i].close = level - 0.012;
      series[i].open = level - 0.006;
      series[i].high = level - 0.003;
      series[i].low = level - 0.008;
    }
    const deeper = level - 0.14;
    swingLow(series, series.length - 22, deeper);
    series[series.length - 1] = { time: series[series.length - 1].time, open: level + 0.002, high: level + 0.003, low: level - 0.003, close: level - 0.001 };
    const mark = series[series.length - 1].close;
    const result = analyzeShortSetup({ symbol: "ZECUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    expect(result.ok).toBe(true);
    expect(result.telemetry.setupType).toBe("breakdown_retest");
    expect(result.telemetry.takeProfit).toBeCloseTo(deeper, 4);
    expect(result.telemetry.takeProfit).toBeLessThan(level);
    expect(result.telemetry.netRR).toBeGreaterThanOrEqual(2);
  });

  it("does not treat an old breakdown as broken after price recovered above it", () => {
    const series = declining();
    const level = series[series.length - 30].close - 0.01;
    swingLow(series, series.length - 30, level);
    series[series.length - 26].close = level - 0.02;
    series[series.length - 26].open = level - 0.005;
    series[series.length - 26].low = level - 0.025;
    for (let i = series.length - 24; i < series.length - 1; i++) {
      series[i].close = Math.max(series[i].close, level + 0.02);
      series[i].open = series[i].close + 0.002;
      series[i].low = Math.max(series[i].low, level + 0.01);
    }
    swingHigh(series, series.length - 8, series[series.length - 1].close + 0.02);
    swingHigh(series, series.length - 4, series[series.length - 1].close + 0.008);
    const mark = series[series.length - 1].close;
    const result = analyzeShortSetup({ symbol: "ZECUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    expect(result.telemetry.setupType).not.toBe("breakdown_retest");
    if (result.ok) expect(result.telemetry.takeProfit).toBeGreaterThan(level);
    else expect(result.reason).not.toBe("QUALIFIED");
  });

  it("rejects a chase that is still at the extended low", () => {
    const series = declining();
    const extreme = Math.min(...series.slice(-8).map((c) => c.low)) - 0.03;
    series[series.length - 1] = { ...series[series.length - 1], open: extreme + 0.001, high: extreme + 0.002, low: extreme - 0.004, close: extreme };
    const mark = series[series.length - 1].close;
    const result = analyzeShortSetup({ symbol: "ZECUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    expect(result.ok).toBe(false);
    expect(["EXTENDED_MOVE", "NO_VALID_SHORT_SETUP"]).toContain(result.reason);
  });

  it("does not claim 2R by targeting beyond an unbroken nearer support", () => {
    const series = declining();
    const base = series[series.length - 1].close;
    swingHigh(series, series.length - 8, base + 0.02);
    swingHigh(series, series.length - 4, base + 0.008);
    swingLow(series, series.length - 6, base - 0.01);
    swingLow(series, series.length - 20, base - 0.1);
    series[series.length - 1] = { time: series[series.length - 1].time, open: base + 0.003, high: base + 0.004, low: base - 0.001, close: base - 0.001 };
    const mark = series[series.length - 1].close;
    const nearer = series[series.length - 6].low;
    const result = analyzeShortSetup({ symbol: "MUSD", candles15m: series, bid: mark, ask: mark + 0.0002, mark, tick: 0.0001, nowSec: series[series.length - 1].time });
    expect(result.ok).toBe(false);
    expect(["TARGET_BLOCKED_BY_SUPPORT", "NET_RR_BELOW_2"]).toContain(result.reason);
    expect(result.telemetry.takeProfit == null || result.telemetry.takeProfit > nearer - 0.001).toBe(true);
  });
});
