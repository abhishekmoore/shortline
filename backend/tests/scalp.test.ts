import { describe, it, expect } from "vitest";
import { evaluateScalp, SCALP_MIN_NET_PROFIT_PCT } from "../src/execution/scalp.js";
import type { Candle } from "../src/execution/setup.js";
import { sizePosition } from "../src/execution/sizing.js";
import { DatabaseManager } from "../src/db/schema.js";

function bars(n: number, start: number, step: number, interval: number, volume = 1000, bearish = true): Candle[] {
  const out: Candle[] = [];
  let price = start;
  for (let i = 0; i < n; i++) {
    price = Math.max(0.2, price + step);
    const open = bearish ? price + 0.0004 : price - 0.0004;
    out.push({ time: 1_900_000_000 + i * interval, open, high: price + 0.0005, low: price - 0.0004, close: price, volume });
  }
  return out;
}

function momentumFixture() {
  const start = 1_900_000_000;
  const m5 = bars(30, 1.05, -0.0002, 300, 2000);
  const now = start + 30 * 300;
  const m1 = bars(40, m5.at(-1)!.close, -0.000015, 60, 2500);
  for (let i = 0; i < m1.length; i++) m1[i].time = now - (m1.length - i) * 60;
  m1.at(-1)!.volume = 4000;
  return { m1, m5, now, start };
}

describe("5-minute short scalp", () => {
  it("detects an early bearish trigger using closed 1m timing and 5m structure", () => {
    const { m1, m5, now } = momentumFixture();
    const result = evaluateScalp({
      symbol: "ARIAUSD", candles1m: m1, candles5m: m5,
      bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001,
      mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now, volume24h: 20000,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.telemetry.setupType).toBe("early_momentum");
      expect(result.telemetry.stopLoss!).toBeGreaterThan(result.telemetry.entry!);
      expect(result.telemetry.takeProfit!).toBeLessThan(result.telemetry.entry!);
    }
  });

  it("does not use an unfinished 5m candle", () => {
    const { m1, m5, now } = momentumFixture();
    m5.push({ time: now - 60, open: 1, high: 2, low: 0.1, close: 0.2, volume: 999999 });
    const result = evaluateScalp({
      symbol: "ARIAUSD", candles1m: m1, candles5m: m5,
      bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001,
      mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now, volume24h: 20000,
    });
    expect(result.ok).toBe(true);
  });

  it("rejects a late chase at the low and a sideways market", () => {
    const { m1, m5, now } = momentumFixture();
    const late = bars(30, 1.2, -0.008, 300, 2000);
    const late1 = bars(40, 0.7, -0.002, 60, 2000);
    for (let i = 0; i < late1.length; i++) late1[i].time = now - (late1.length - i) * 60;
    const lateResult = evaluateScalp({
      symbol: "LATEUSD", candles1m: late1, candles5m: late,
      bid: late1.at(-1)!.close, ask: late1.at(-1)!.close + 0.0001,
      mark: late1.at(-1)!.close, tick: 0.0001, nowSec: now, volume24h: 20000,
    });
    expect(lateResult.ok).toBe(false);
    const flat = bars(30, 1, 0, 300, 1000, false).map((c) => ({ ...c, high: 1.0002, low: 0.9998, close: 1, open: 1 }));
    const flat1 = bars(40, 1, 0, 60, 1000, false).map((c) => ({ ...c, high: 1.0002, low: 0.9998, close: 1, open: 1 }));
    for (let i = 0; i < flat1.length; i++) flat1[i].time = now - (flat1.length - i) * 60;
    const flatResult = evaluateScalp({
      symbol: "FLATUSD", candles1m: flat1, candles5m: flat,
      bid: 1, ask: 1.0001, mark: 1, tick: 0.0001, nowSec: now, volume24h: 20000,
    });
    expect(flatResult.ok).toBe(false);
    expect(flatResult.reason).toBe("SIDEWAYS");
    expect(m1.length).toBeGreaterThan(0);
    expect(m5.length).toBeGreaterThan(0);
  });

  it("rejects excessive spread and thin volume", () => {
    const { m1, m5, now } = momentumFixture();
    const wide = evaluateScalp({
      symbol: "ARIAUSD", candles1m: m1, candles5m: m5,
      bid: 1, ask: 1.01, mark: 1, tick: 0.0001, nowSec: now, volume24h: 20000,
    });
    expect(wide.reason).toBe("EXCESSIVE_SPREAD");
    const thin = evaluateScalp({
      symbol: "ARIAUSD", candles1m: m1, candles5m: m5,
      bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001,
      mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now, volume24h: 10,
    });
    expect(thin.reason).toBe("LOW_LIQUIDITY");
  });

  it("rejects strong bullish 15m/1h regimes", () => {
    const { m1, m5, now } = momentumFixture();
    const bullish = bars(60, 0.8, 0.001, 900, 1000, false);
    for (let i = 0; i < bullish.length; i++) bullish[i].time = now - (bullish.length - i) * 900;
    const result = evaluateScalp({
      symbol: "ARIAUSD", candles1m: m1, candles5m: m5, candles15m: bullish,
      bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001,
      mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now, volume24h: 20000,
    });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("HIGHER_TIMEFRAME_BULLISH_REGIME");
  });
});

describe("risk-based sizing", () => {
  it("caps planned loss at 1% of $91 equity after fees and slippage", () => {
    const r = sizePosition({
      equity: 91, available: 91, entryPrice: 1, stopLoss: 1.02,
      leverage: 3, marginFraction: 0.05, riskFraction: 0.01,
      contractValue: 1, minSize: 0.001, quantityPrecision: 3,
      feeRate: 0.0005, slippageRate: 0.0005,
    });
    expect(r.ok).toBe(true);
    expect(r.riskBudget).toBeCloseTo(0.91, 2);
    expect(r.estimatedRisk).toBeLessThanOrEqual(0.91 + 1e-8);
    expect(r.actualMargin).toBeLessThanOrEqual(91 * 0.05 + 1e-8);
  });

  it("rejects a minimum contract that exceeds the risk budget", () => {
    const r = sizePosition({
      equity: 91, available: 91, entryPrice: 100, stopLoss: 102,
      leverage: 3, marginFraction: 0.05, riskFraction: 0.01,
      contractValue: 1, minSize: 1, quantityPrecision: 0,
      feeRate: 0.0005, slippageRate: 0.0005,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("MIN_SIZE_EXCEEDS_RISK_OR_MARGIN_CAP");
  });
});

describe("scalp signal idempotency", () => {
  it("claims the same signal only once", () => {
    const db = new DatabaseManager(":memory:");
    expect(db.claimSignal("ARIAUSD:early_momentum:1", "ARIAUSD")).toBe(true);
    expect(db.claimSignal("ARIAUSD:early_momentum:1", "ARIAUSD")).toBe(false);
    db.db.close();
  });
});
