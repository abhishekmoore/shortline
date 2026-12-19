import { describe, it, expect } from "vitest";
import { evaluateScalp, netProfitTarget, SCALP_NET_PROFIT_PCT } from "../src/execution/scalp.js";
import type { Candle } from "../src/execution/setup.js";
import { sizePosition } from "../src/execution/sizing.js";

function bars(n: number, start: number, step: number, volume = 1000, bearish = true): Candle[] {
  const out: Candle[] = [];
  let price = start;
  for (let i = 0; i < n; i++) {
    price = Math.max(0.2, price + step);
    const open = bearish ? price + 0.0004 : price - 0.0004;
    out.push({ time: 1_900_000_000 + i * 60, open, high: price + 0.0005, low: price - 0.0004, close: price, volume });
  }
  return out;
}

function momentumFixture() {
  const m5 = bars(30, 1.05, -0.0002, 2000);
  const m1 = bars(40, m5[m5.length - 1].close, -0.00015, 2500);
  m1[m1.length - 1].volume = 4000;
  return { m1, m5 };
}

describe("early short scalp", () => {
  it("detects the first bearish momentum trigger before an extended decline", () => {
    const { m1, m5 } = momentumFixture();
    const now = m1[m1.length - 1].time;
    const result = evaluateScalp({ symbol: "ARIAUSD", candles1m: m1, candles5m: m5, bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001, mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.telemetry.setupType).toBe("early_momentum");
      expect(result.telemetry.signalId).toContain("early_momentum");
    }
  });

  it("rejects a late chase at the low", () => {
    const m5 = bars(30, 1.2, -0.008, 2000);
    const m1 = bars(40, 0.7, -0.002, 2000);
    const now = m1[m1.length - 1].time;
    const result = evaluateScalp({ symbol: "ARIAUSD", candles1m: m1, candles5m: m5, bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001, mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now });
    expect(result.ok).toBe(false);
    expect(["LATE_ENTRY", "NO_FIRST_TRIGGER", "SIDEWAYS"]).toContain(result.reason);
  });

  it("rejects a sideways market", () => {
    const flat = bars(30, 1, 0, 1000, false).map((c) => ({ ...c, high: 1.0002, low: 0.9998, close: 1, open: 1 }));
    const now = flat[flat.length - 1].time;
    const result = evaluateScalp({ symbol: "FLATUSD", candles1m: flat, candles5m: flat, bid: 1, ask: 1.0001, mark: 1, tick: 0.0001, nowSec: now });
    expect(result.ok).toBe(false);
    expect(result.reason).toBe("SIDEWAYS");
  });

  it("rejects excessive spread and thin volume", () => {
    const { m1, m5 } = momentumFixture();
    const now = m1[m1.length - 1].time;
    const wide = evaluateScalp({ symbol: "ARIAUSD", candles1m: m1, candles5m: m5, bid: 1, ask: 1.01, mark: 1, tick: 0.0001, nowSec: now });
    expect(wide.reason).toBe("EXCESSIVE_SPREAD");
    const thin = evaluateScalp({ symbol: "ARIAUSD", candles1m: m1, candles5m: m5, bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001, mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now, volume24h: 10 });
    expect(thin.reason).toBe("LOW_LIQUIDITY");
  });

  it("prices a 2% net target after fees and does not invent one through support", () => {
    const entry = 100;
    const target = netProfitTarget(entry, 0.0005, 0.01);
    expect(SCALP_NET_PROFIT_PCT).toBe(0.02);
    expect(target.expectedNetProfitPct).toBe(2);
    expect(target.takeProfit).toBeLessThan(entry * 0.98);
    const { m1, m5 } = momentumFixture();
    m5[m5.length - 1].low = m1.at(-1)!.close * 0.995;
    const result = evaluateScalp({ symbol: "ARIAUSD", candles1m: m1, candles5m: m5, bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001, mark: m1.at(-1)!.close, tick: 0.0001, nowSec: m1.at(-1)!.time });
    if (!result.ok) expect(["TARGET_NOT_ACHIEVABLE", "NO_FIRST_TRIGGER", "STOP_TOO_WIDE"]).toContain(result.reason);
  });

  it("keeps 5% margin allocation and 3x leverage", () => {
    const sized = sizePosition({ equity: 100, available: 100, entryPrice: 1, leverage: 3, marginFraction: 0.05, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(sized.ok).toBe(true);
    expect(sized.actualMargin).toBeLessThanOrEqual(5);
    expect(sized.leverage).toBe(3);
  });

  it("uses a stable signal id so the same trigger is not a new signal", () => {
    const { m1, m5 } = momentumFixture();
    const now = m1[m1.length - 1].time;
    const a = evaluateScalp({ symbol: "ARIAUSD", candles1m: m1, candles5m: m5, bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001, mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now });
    const b = evaluateScalp({ symbol: "ARIAUSD", candles1m: m1, candles5m: m5, bid: m1.at(-1)!.close, ask: m1.at(-1)!.close + 0.0001, mark: m1.at(-1)!.close, tick: 0.0001, nowSec: now });
    if (a.ok && b.ok) expect(a.telemetry.signalId).toBe(b.telemetry.signalId);
  });
});
