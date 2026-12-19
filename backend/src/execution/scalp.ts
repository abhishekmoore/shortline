import type { Candle } from "./setup.js";

export const SCALP_NET_PROFIT_PCT = 0.02;
export const SCALP_MAX_HOLD_SEC = 30 * 60;
export const SCALP_FEE_RATE = 0.0005;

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
  volume24h?: number | null;
}

export interface ScalpTelemetry {
  symbol: string;
  setupType: "early_momentum" | "breakdown_retest" | null;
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
  for (let i = 1; i < candles.length; i++) trs.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close)));
  return ema(trs, period);
}

function snap(price: number, tick: number, direction: "up" | "down"): number {
  if (!Number.isFinite(tick) || tick <= 0) return price;
  const steps = direction === "up" ? Math.ceil(price / tick - 1e-12) : Math.floor(price / tick + 1e-12);
  return Number((steps * tick).toFixed(8));
}

export function netProfitTarget(entry: number, feeRate = SCALP_FEE_RATE, slippage = 0): { takeProfit: number; feesPct: number; slippagePct: number; expectedNetProfitPct: number } {
  const feesPct = feeRate * 2 * 100;
  const slippagePct = entry > 0 ? (slippage / entry) * 100 : 0;
  const requiredMove = SCALP_NET_PROFIT_PCT + feeRate * 2 + (entry > 0 ? slippage / entry : 0);
  return {
    takeProfit: entry * (1 - requiredMove),
    feesPct: Number(feesPct.toFixed(4)),
    slippagePct: Number(slippagePct.toFixed(4)),
    expectedNetProfitPct: Number((SCALP_NET_PROFIT_PCT * 100).toFixed(2)),
  };
}

function blank(symbol: string, reason: string): ScalpTelemetry {
  return { symbol, setupType: null, score: 0, entry: null, stopLoss: null, takeProfit: null, expectedNetProfitPct: null, feesPct: null, slippagePct: null, triggerTime: null, signalId: null, reason };
}

export function evaluateScalp(input: ScalpInput): ScalpResult {
  const feeRate = input.feeRate ?? SCALP_FEE_RATE;
  const m1 = input.candles1m.filter((c) => c.close > 0);
  const m5 = input.candles5m.filter((c) => c.close > 0);
  if (m1.length < 20 || m5.length < 20) return { ok: false, reason: "INSUFFICIENT_SCALP_DATA", telemetry: blank(input.symbol, "INSUFFICIENT_SCALP_DATA") };
  const last1 = last(m1)!;
  if (input.nowSec - last1.time > 120) return { ok: false, reason: "STALE_MARKET_DATA", telemetry: blank(input.symbol, "STALE_MARKET_DATA") };
  const mark = input.mark > 0 ? input.mark : last1.close;
  const bid = input.bid > 0 ? input.bid : mark;
  const ask = input.ask > 0 ? input.ask : mark;
  const spread = Math.max(0, ask - bid);
  if (spread / mark > 0.003) return { ok: false, reason: "EXCESSIVE_SPREAD", telemetry: blank(input.symbol, "EXCESSIVE_SPREAD") };
  if (input.volume24h == null || !Number.isFinite(input.volume24h) || input.volume24h < 1000) return { ok: false, reason: "LOW_LIQUIDITY", telemetry: blank(input.symbol, "LOW_LIQUIDITY") };

  const h1 = input.candles1h || [];
  if (h1.length >= 50) {
    const closes = h1.map((c) => c.close);
    const e20 = ema(closes, 20);
    const e50 = ema(closes, 50);
    if (e20 && e50 && e20 > e50 && last(closes)! > e20) return { ok: false, reason: "HIGHER_TIMEFRAME_NOT_BEARISH", telemetry: blank(input.symbol, "HIGHER_TIMEFRAME_NOT_BEARISH") };
  }

  const atr5 = atr(m5) || mark * 0.004;
  const recentHigh = Math.max(...m5.slice(-12).map((c) => c.high));
  const recentLow = Math.min(...m5.slice(-12).map((c) => c.low));
  const dropFromHigh = (recentHigh - mark) / recentHigh;
  const range = recentHigh - recentLow;
  const avgVol = m1.slice(-11, -1).reduce((s, c) => s + (c.volume || 0), 0) / 10;
  const volExpand = avgVol > 0 ? (last1.volume || 0) / avgVol : 1;
  if (dropFromHigh < 0.002 && range / mark < 0.002) return { ok: false, reason: "SIDEWAYS", telemetry: blank(input.symbol, "SIDEWAYS") };

  const closes5 = m5.map((c) => c.close);
  const emaFast = ema(closes5, 8);
  const emaPrev = ema(closes5.slice(0, -3), 8);
  const momentumDown = emaFast !== null && emaPrev !== null && emaFast < emaPrev && last1.close < last1.open && last1.close < m1[m1.length - 2].close;
  const exhausted = dropFromHigh > 0.015 && mark <= recentLow + atr5 * 0.15;
  if (exhausted && !momentumDown) return { ok: false, reason: "LATE_ENTRY", telemetry: blank(input.symbol, "LATE_ENTRY") };

  const swingLow = Math.min(...m5.slice(-8, -2).map((c) => c.low));
  const broke = m5.slice(-6, -1).some((c) => c.close < swingLow);
  const reclaimed = m5.slice(-3).every((c) => c.close > swingLow);
  if (broke && reclaimed) return { ok: false, reason: "FALSE_BREAKDOWN", telemetry: blank(input.symbol, "FALSE_BREAKDOWN") };
  const retest = broke && !reclaimed && mark <= swingLow + atr5 * 0.35 && mark >= swingLow - atr5 * 0.25 && last1.close < last1.open;

  let setupType: "early_momentum" | "breakdown_retest" | null = null;
  if (retest && volExpand >= 1.1) setupType = "breakdown_retest";
  else if (momentumDown && volExpand >= 1.15 && dropFromHigh < 0.012) setupType = "early_momentum";
  if (!setupType) return { ok: false, reason: "NO_FIRST_TRIGGER", telemetry: blank(input.symbol, "NO_FIRST_TRIGGER") };
  if (volExpand < 1.1) return { ok: false, reason: "NO_VOLUME_CONFIRMATION", telemetry: blank(input.symbol, "NO_VOLUME_CONFIRMATION") };

  const entry = snap(bid, input.tick, "down");
  const stopBase = setupType === "breakdown_retest" ? Math.max(last1.high, swingLow + atr5 * 0.2) : last1.high;
  const stopLoss = snap(stopBase + Math.max(spread, input.tick * 2), input.tick, "up");
  if (!(stopLoss > entry) || (stopLoss - entry) / entry > 0.03) return { ok: false, reason: "STOP_TOO_WIDE", telemetry: { ...blank(input.symbol, "STOP_TOO_WIDE"), setupType, entry, stopLoss } };
  const target = netProfitTarget(entry, feeRate, spread);
  const below = m5.slice(-20).map((c) => c.low).filter((price) => price < entry);
  const nearestSupport = below.length ? Math.max(...below) : Number.NaN;
  if (Number.isFinite(nearestSupport) && nearestSupport > target.takeProfit) {
    return { ok: false, reason: "TARGET_NOT_ACHIEVABLE", telemetry: { ...blank(input.symbol, "TARGET_NOT_ACHIEVABLE"), setupType, entry, stopLoss, takeProfit: target.takeProfit } };
  }
  const score = Math.round((setupType === "breakdown_retest" ? 35 : 30) + Math.min(20, volExpand * 8) + Math.min(15, (1 - spread / mark / 0.003) * 15) + (momentumDown ? 15 : 0));
  const signalId = `${input.symbol}:${setupType}:${last1.time}`;
  return {
    ok: true,
    telemetry: {
      symbol: input.symbol,
      setupType,
      score,
      entry,
      stopLoss,
      takeProfit: snap(target.takeProfit, input.tick, "down"),
      expectedNetProfitPct: target.expectedNetProfitPct,
      feesPct: target.feesPct,
      slippagePct: target.slippagePct,
      triggerTime: last1.time,
      signalId,
      reason: "FIRST_TRIGGER",
    },
  };
}
