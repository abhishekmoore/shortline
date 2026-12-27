import type { Candle } from "./setup.js";

export const SCALP_MAX_HOLD_SEC = 30 * 60;
export const SCALP_FEE_RATE = 0.0005;
export const SCALP_MIN_NET_PROFIT_PCT = 0.001;

export interface ScalpInput {
  symbol: string;
  candles1m: Candle[];
  candles5m: Candle[];
  candles15m?: Candle[];
  candles1h?: Candle[];
  bid: number;
  ask: number;
  mark: number;
  tick: number;
  nowSec: number;
  feeRate?: number;
  slippageRate?: number;
  minNetProfitPct?: number;
  volume24h?: number | null;
}

export interface ScalpTelemetry {
  symbol: string;
  setupType: "early_momentum" | "breakdown_retest" | "pullback_rejection" | null;
  score: number;
  entry: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  expectedNetProfitPct: number | null;
  feesPct: number | null;
  slippagePct: number | null;
  triggerTime: number | null;
  signalId: string | null;
  reason: string;
}

export type ScalpResult = { ok: true; telemetry: ScalpTelemetry } | { ok: false; reason: string; telemetry: ScalpTelemetry };

function last<T>(values: T[]): T | undefined {
  return values[values.length - 1];
}

function ema(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) prev = values[i] * k + prev * (1 - k);
  return prev;
}

function atr(candles: Candle[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    trs.push(Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close),
    ));
  }
  return ema(trs, period);
}

function snap(price: number, tick: number, direction: "up" | "down"): number {
  if (!Number.isFinite(tick) || tick <= 0) return price;
  const steps = direction === "up" ? Math.ceil(price / tick - 1e-12) : Math.floor(price / tick + 1e-12);
  return Number((steps * tick).toFixed(8));
}

function closed(candles: Candle[], intervalSec: number, nowSec: number): Candle[] {
  return candles
    .filter((c) => Number.isFinite(c.time) && c.close > 0 && c.time + intervalSec <= nowSec)
    .sort((a, b) => a.time - b.time);
}

function bullishRegime(candles: Candle[]): boolean {
  if (candles.length < 50) return false;
  const closes = candles.map((c) => c.close);
  const e20 = ema(closes, 20);
  const e50 = ema(closes, 50);
  const current = last(closes)!;
  return e20 !== null && e50 !== null && e20 > e50 && current > e20;
}

function blank(symbol: string, reason: string): ScalpTelemetry {
  return {
    symbol, setupType: null, score: 0, entry: null, stopLoss: null, takeProfit: null,
    expectedNetProfitPct: null, feesPct: null, slippagePct: null, triggerTime: null,
    signalId: null, reason,
  };
}

export function evaluateScalp(input: ScalpInput): ScalpResult {
  const feeRate = input.feeRate ?? SCALP_FEE_RATE;
  const slippageRate = input.slippageRate ?? 0.0005;
  const minNetProfitPct = input.minNetProfitPct ?? SCALP_MIN_NET_PROFIT_PCT;
  const m1 = closed(input.candles1m, 60, input.nowSec);
  const m5 = closed(input.candles5m, 300, input.nowSec);
  const m15 = closed(input.candles15m ?? [], 900, input.nowSec);
  const h1 = closed(input.candles1h ?? [], 3600, input.nowSec);

  if (m1.length < 20 || m5.length < 20) {
    return { ok: false, reason: "INSUFFICIENT_CLOSED_SCALP_DATA", telemetry: blank(input.symbol, "INSUFFICIENT_CLOSED_SCALP_DATA") };
  }
  const last1 = last(m1)!;
  const last5 = last(m5)!;
  if (input.nowSec - (last5.time + 300) > 600) {
    return { ok: false, reason: "STALE_5M_STRUCTURE", telemetry: blank(input.symbol, "STALE_5M_STRUCTURE") };
  }
  if (input.nowSec - (last1.time + 60) > 120) {
    return { ok: false, reason: "STALE_MARKET_DATA", telemetry: blank(input.symbol, "STALE_MARKET_DATA") };
  }

  const mark = input.mark > 0 ? input.mark : last1.close;
  const bid = input.bid > 0 ? input.bid : mark;
  const ask = input.ask > 0 ? input.ask : mark;
  if (!(mark > 0) || !(bid > 0) || !(ask >= bid)) {
    return { ok: false, reason: "INVALID_QUOTE", telemetry: blank(input.symbol, "INVALID_QUOTE") };
  }
  const spread = ask - bid;
  if (spread / mark > 0.003) {
    return { ok: false, reason: "EXCESSIVE_SPREAD", telemetry: blank(input.symbol, "EXCESSIVE_SPREAD") };
  }
  if (input.volume24h == null || !Number.isFinite(input.volume24h) || input.volume24h < 1000) {
    return { ok: false, reason: "LOW_LIQUIDITY", telemetry: blank(input.symbol, "LOW_LIQUIDITY") };
  }

  if (bullishRegime(m15) || bullishRegime(h1)) {
    return { ok: false, reason: "HIGHER_TIMEFRAME_BULLISH_REGIME", telemetry: blank(input.symbol, "HIGHER_TIMEFRAME_BULLISH_REGIME") };
  }

  const atr5 = atr(m5);
  if (atr5 === null || atr5 <= 0) {
    return { ok: false, reason: "INVALID_5M_ATR", telemetry: blank(input.symbol, "INVALID_5M_ATR") };
  }

  const recentHigh = Math.max(...m5.slice(-12).map((c) => c.high));
  const recentLow = Math.min(...m5.slice(-12).map((c) => c.low));
  const dropFromHigh = (recentHigh - mark) / recentHigh;
  const range = recentHigh - recentLow;
  const avgVol = m1.slice(-11, -1).reduce((s, c) => s + (c.volume || 0), 0) / 10;
  const volExpand = avgVol > 0 ? (last1.volume || 0) / avgVol : 1;
  if (dropFromHigh < 0.002 && range / mark < 0.002) {
    return { ok: false, reason: "SIDEWAYS", telemetry: blank(input.symbol, "SIDEWAYS") };
  }

  const closes5 = m5.map((c) => c.close);
  const emaFast = ema(closes5, 8);
  const emaSlow = ema(closes5, 21);
  const emaPrev = ema(closes5.slice(0, -3), 8);
  const momentumDown = emaFast !== null && emaPrev !== null &&
    emaFast < emaPrev && last1.close < last1.open && last1.close < m1[m1.length - 2].close;
  const exhausted = dropFromHigh > 0.015 && mark <= recentLow + atr5 * 0.15;
  if (exhausted && !momentumDown) {
    return { ok: false, reason: "LATE_ENTRY", telemetry: blank(input.symbol, "LATE_ENTRY") };
  }

  const swingLow = Math.min(...m5.slice(-8, -2).map((c) => c.low));
  const broke = m5.slice(-6, -1).some((c) => c.close < swingLow);
  const reclaimed = m5.slice(-3).every((c) => c.close > swingLow);
  if (broke && reclaimed) {
    return { ok: false, reason: "FALSE_BREAKDOWN", telemetry: blank(input.symbol, "FALSE_BREAKDOWN") };
  }
  const retest = broke && !reclaimed &&
    mark <= swingLow + atr5 * 0.35 && mark >= swingLow - atr5 * 0.25 &&
    last1.close < last1.open;

  // A second entry path catches bearish pullback continuations that do not
  // produce a fresh breakdown. Require a bearish 5m EMA structure, a pullback
  // into the fast EMA area, and a closed 1m rejection candle.
  const previous1 = m1[m1.length - 2];
  const bearishStructure = emaFast !== null && emaSlow !== null && emaFast < emaSlow && last5.close < emaSlow;
  const pullbackZone = emaFast !== null && mark >= emaFast - atr5 * 0.15 && mark <= emaFast + atr5 * 0.45;
  const rejectionCandle = last1.close < last1.open &&
    last1.close < previous1.close &&
    (last1.high - Math.max(last1.open, last1.close)) >= Math.max(last1.close - last1.low, input.tick);
  const pullbackRejection = bearishStructure && pullbackZone && rejectionCandle &&
    dropFromHigh < 0.02 && !exhausted;

  let setupType: "early_momentum" | "breakdown_retest" | "pullback_rejection" | null = null;
  if (retest && volExpand >= 1.1) setupType = "breakdown_retest";
  else if (pullbackRejection && volExpand >= 0.8) setupType = "pullback_rejection";
  else if (momentumDown && volExpand >= 1.0 && dropFromHigh < 0.012) setupType = "early_momentum";
  if (!setupType) {
    return { ok: false, reason: "NO_FIRST_TRIGGER", telemetry: blank(input.symbol, "NO_FIRST_TRIGGER") };
  }

  const entry = snap(bid, input.tick, "down");
  const swingHigh = Math.max(...m5.slice(-6).map((c) => c.high));
  const stopBuffer = Math.max(atr5 * 0.15, spread, input.tick * 2);
  const stopLoss = snap(swingHigh + stopBuffer, input.tick, "up");
  const stopDistancePct = (stopLoss - entry) / entry;
  if (!(stopLoss > entry) || stopDistancePct > 0.03) {
    return { ok: false, reason: "STOP_TOO_WIDE", telemetry: { ...blank(input.symbol, "STOP_TOO_WIDE"), setupType, entry, stopLoss } };
  }

  const roundTripCostPct = feeRate * 2 + slippageRate * 2 + spread / entry;
  const minimumMovePct = roundTripCostPct + minNetProfitPct;
  const minimumProfitTarget = entry * (1 - minimumMovePct);
  const supportLevels = m5.slice(-20, -1).map((c) => c.low).filter((price) => price < entry);
  const nearestSupport = supportLevels.length ? Math.max(...supportLevels) : null;
  let takeProfit: number;
  if (nearestSupport !== null) {
    takeProfit = snap(nearestSupport + atr5 * 0.1, input.tick, "up");
    if (takeProfit > minimumProfitTarget) {
      return {
        ok: false,
        reason: "SUPPORT_TOO_CLOSE_AFTER_COSTS",
        telemetry: { ...blank(input.symbol, "SUPPORT_TOO_CLOSE_AFTER_COSTS"), setupType, entry, stopLoss, takeProfit },
      };
    }
  } else {
    const distance = Math.max(atr5 * 1.2, entry * minimumMovePct);
    takeProfit = snap(entry - distance, input.tick, "down");
  }

  const rewardDistance = entry - takeProfit;
  if (!(takeProfit > 0 && takeProfit < entry) || rewardDistance / (stopLoss - entry) < 1) {
    return {
      ok: false,
      reason: "INSUFFICIENT_NET_REWARD_TO_RISK",
      telemetry: { ...blank(input.symbol, "INSUFFICIENT_NET_REWARD_TO_RISK"), setupType, entry, stopLoss, takeProfit },
    };
  }

  const expectedNetProfitPct = (rewardDistance / entry - roundTripCostPct) * 100;
  const score = Math.round(
    (setupType === "breakdown_retest" ? 35 : setupType === "pullback_rejection" ? 33 : 30) +
    Math.min(20, volExpand * 8) +
    Math.min(15, (1 - spread / mark / 0.003) * 15) +
    (momentumDown ? 15 : 0),
  );
  const signalId = `${input.symbol}:${setupType}:${last1.time}`;

  return {
    ok: true,
    telemetry: {
      symbol: input.symbol,
      setupType,
      score,
      entry,
      stopLoss,
      takeProfit,
      expectedNetProfitPct: Number(expectedNetProfitPct.toFixed(4)),
      feesPct: Number((feeRate * 2 * 100).toFixed(4)),
      slippagePct: Number((slippageRate * 2 * 100 + spread / entry * 100).toFixed(4)),
      triggerTime: last1.time,
      signalId,
      reason: "FIRST_TRIGGER",
    },
  };
}
