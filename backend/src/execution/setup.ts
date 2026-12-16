export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface SetupInput {
  symbol: string;
  candles15m: Candle[];
  candles1h?: Candle[];
  candles4h?: Candle[];
  bid: number;
  ask: number;
  mark: number;
  tick: number;
  nowSec: number;
  takerFeeRate?: number;
  maxAgeSec?: number;
}

export interface SetupTelemetry {
  symbol: string;
  setupType: string | null;
  direction: string;
  entry: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  riskPct: number | null;
  rewardPct: number | null;
  grossRR: number | null;
  netRR: number | null;
  atr: number | null;
  support: number | null;
  resistance: number | null;
  confirmation: string;
  qualified: boolean;
  reason: string;
}

export type SetupResult = { ok: true; telemetry: SetupTelemetry } | { ok: false; reason: string; telemetry: SetupTelemetry };

function last<T>(values: T[]): T | undefined {
  return values[values.length - 1];
}

function emaLast(values: number[], period: number): number | null {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let prev = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) prev = values[i] * k + prev * (1 - k);
  return prev;
}

function atrLast(candles: Candle[], period = 14): number | null {
  if (candles.length < period + 1) return null;
  const trs: number[] = [];
  for (let i = 1; i < candles.length; i++) {
    trs.push(Math.max(candles[i].high - candles[i].low, Math.abs(candles[i].high - candles[i - 1].close), Math.abs(candles[i].low - candles[i - 1].close)));
  }
  return emaLast(trs, period);
}

function rsiLast(values: number[], period = 14): number | null {
  if (values.length < period + 1) return null;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i] - values[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  gains /= period;
  losses /= period;
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    gains = (gains * (period - 1) + (diff > 0 ? diff : 0)) / period;
    losses = (losses * (period - 1) + (diff < 0 ? -diff : 0)) / period;
  }
  return losses === 0 ? 100 : 100 - 100 / (1 + gains / losses);
}

export function swingHighs(candles: Candle[], span = 2): { index: number; price: number }[] {
  const out: { index: number; price: number }[] = [];
  for (let i = span; i < candles.length - span; i++) {
    const high = candles[i].high;
    let swing = true;
    for (let j = 1; j <= span; j++) {
      if (candles[i - j].high >= high || candles[i + j].high > high) swing = false;
    }
    if (swing) out.push({ index: i, price: high });
  }
  return out;
}

export function swingLows(candles: Candle[], span = 2): { index: number; price: number }[] {
  const out: { index: number; price: number }[] = [];
  for (let i = span; i < candles.length - span; i++) {
    const low = candles[i].low;
    let swing = true;
    for (let j = 1; j <= span; j++) {
      if (candles[i - j].low <= low || candles[i + j].low < low) swing = false;
    }
    if (swing) out.push({ index: i, price: low });
  }
  return out;
}

function snap(price: number, tick: number, direction: "up" | "down"): number {
  if (!Number.isFinite(tick) || tick <= 0) return price;
  const steps = direction === "up" ? Math.ceil(price / tick - 1e-12) : Math.floor(price / tick + 1e-12);
  const decimals = Math.min(12, (tick.toString().split(".")[1] || "").length);
  return Number((steps * tick).toFixed(decimals));
}


function latestBreakIndex(candles: Candle[], swing: { index: number; price: number }): number {
  let breakAt = -1;
  for (let i = swing.index + 1; i < candles.length - 1; i++) {
    if (candles[i].close < swing.price) breakAt = i;
  }
  return breakAt;
}

function isRecentConfirmedBreakdown(swing: { index: number; price: number } | undefined, candles: Candle[], mark: number, atr: number): boolean {
  if (!swing) return false;
  if (swing.index < candles.length - 36 || swing.index > candles.length - 4) return false;
  const breakAt = latestBreakIndex(candles, swing);
  // An old breach does not keep the level broken after it has been left behind.
  if (breakAt < 0 || breakAt < candles.length - 16) return false;
  const reclaimed = candles.slice(breakAt + 1, -1).some((c) => c.close > swing.price) && mark > swing.price + atr * 0.45;
  return !reclaimed;
}

function recentlyBrokenSupport(lows: { index: number; price: number }[], candles: Candle[], mark: number, atr: number): number | null {
  const recent = lows.filter((s) => s.index >= candles.length - 36 && s.index <= candles.length - 4);
  for (const swing of [...recent].reverse()) {
    const retesting = mark <= swing.price + atr * 0.45 && mark >= swing.price - atr * 0.4;
    if (retesting && isRecentConfirmedBreakdown(swing, candles, mark, atr)) return swing.price;
  }
  return null;
}

function fail(telemetry: SetupTelemetry, reason: string): SetupResult {
  return { ok: false, reason, telemetry: { ...telemetry, qualified: false, reason } };
}

export function analyzeShortSetup(input: SetupInput): SetupResult {
  const feeRate = input.takerFeeRate ?? 0.0005;
  const maxAge = input.maxAgeSec ?? 20 * 60;
  const base: SetupTelemetry = {
    symbol: input.symbol,
    setupType: null,
    direction: "unknown",
    entry: null,
    stopLoss: null,
    takeProfit: null,
    riskPct: null,
    rewardPct: null,
    grossRR: null,
    netRR: null,
    atr: null,
    support: null,
    resistance: null,
    confirmation: "not evaluated",
    qualified: false,
    reason: "",
  };
  const candles = input.candles15m.filter((c) => Number.isFinite(c.close) && c.close > 0);
  if (candles.length < 50) return fail(base, "INSUFFICIENT_15M_DATA");
  const lastCandle = last(candles)!;
  if (input.nowSec - lastCandle.time > maxAge) return fail(base, "STALE_MARKET_DATA");
  const closes = candles.map((c) => c.close);
  const atr = atrLast(candles);
  if (!atr || atr <= 0) return fail({ ...base, atr }, "ATR_UNAVAILABLE");
  const ema20 = emaLast(closes, 20);
  const ema50 = emaLast(closes, 50);
  const rsi = rsiLast(closes);
  if (ema20 === null || ema50 === null) return fail({ ...base, atr }, "INSUFFICIENT_15M_DATA");

  const h1 = input.candles1h || [];
  const h1Closes = h1.map((c) => c.close);
  const h1Ema20 = emaLast(h1Closes, 20);
  const h1Ema50 = emaLast(h1Closes, 50);
  if (h1.length >= 50 && h1Ema20 !== null && h1Ema50 !== null && h1Ema20 > h1Ema50 && last(h1Closes)! > h1Ema20) {
    return fail({ ...base, atr, direction: "bullish" }, "HIGHER_TIMEFRAME_NOT_BEARISH");
  }
  const h4 = input.candles4h || [];
  const h4Ema50 = emaLast(h4.map((c) => c.close), 50);
  if (h4.length >= 50 && h4Ema50 !== null && last(h4)!.close > h4Ema50) {
    return fail({ ...base, atr, direction: "bullish" }, "HIGHER_TIMEFRAME_NOT_BEARISH");
  }

  const highs = swingHighs(candles);
  const lows = swingLows(candles);
  const mark = input.mark > 0 ? input.mark : lastCandle.close;
  const bid = input.bid > 0 ? input.bid : mark;
  const ask = input.ask > 0 ? input.ask : mark;
  const spread = Math.max(0, ask - bid);
  if (spread / mark > 0.005) return fail({ ...base, atr }, "EXCESSIVE_SPREAD");
  const resistance = [...highs].reverse().find((s) => s.price >= mark * 0.995)?.price ?? Math.max(...candles.slice(-20).map((c) => c.high));
  const supportsBelow = lows.filter((s) => s.price < mark).map((s) => s.price);
  const support = supportsBelow.length ? Math.max(...supportsBelow) : null;
  const lowerHigh = highs.length >= 2 && highs[highs.length - 1].price < highs[highs.length - 2].price;
  const nearResistance = Math.abs(mark - resistance) <= atr * 0.8;
  const bearishClose = lastCandle.close < lastCandle.open;
  const extendedNow = mark < ema20 - atr * 2;
  const recentExtended = candles.slice(-12).some((c) => c.low < ema20 - atr * 2);
  const recentExtreme = Math.min(...candles.slice(-12).map((c) => c.low));
  const offTheLow = mark > recentExtreme + atr * 0.35;
  const pulledBack = mark >= ema20 - atr * 1.2 && mark <= ema20 + atr * 0.5;
  const rejectedPullback = bearishClose && lastCandle.close <= ema20;
  const pullbackContinuation = ema20 < ema50 && recentExtended && pulledBack && rejectedPullback && !extendedNow;
  const failedRecovery = ema20 < ema50 && lowerHigh && lastCandle.high >= ema20 && lastCandle.close < ema20 && bearishClose && !extendedNow;
  const brokenSupport = recentlyBrokenSupport(lows, candles, mark, atr);
  const breakdownRetest = brokenSupport !== null && bearishClose && offTheLow;
  const freshStructureAfterExtension = recentExtended && offTheLow && ema20 < ema50 && (lowerHigh || rejectedPullback || failedRecovery || breakdownRetest);
  const resistanceRejection = nearResistance && bearishClose && lastCandle.high >= resistance * 0.997 && (rsi ?? 50) < 62;
  let setupType = "none";
  if (failedRecovery) setupType = "failed_recovery";
  else if (breakdownRetest) setupType = "breakdown_retest";
  else if (pullbackContinuation) setupType = "pullback_continuation";
  else if (resistanceRejection) setupType = "resistance_rejection";
  else if (lowerHigh && ema20 < ema50 && (offTheLow || !extendedNow)) setupType = "lower_high_continuation";
  else if (ema20 < ema50 && (rsi ?? 50) < 48 && bearishClose && !extendedNow) setupType = "bearish_momentum";
  if (setupType === "none") return fail({ ...base, atr, support, resistance, direction: ema20 < ema50 ? "bearish" : "neutral" }, "NO_VALID_SHORT_SETUP");
  // An extended move is not a reason to ignore a fresh short that formed after the low.
  if (extendedNow && !freshStructureAfterExtension) return fail({ ...base, atr, support, resistance, setupType, direction: "bearish" }, "EXTENDED_MOVE");

  const entry = snap(bid, input.tick, "down");
  if (!(entry > 0)) return fail({ ...base, atr, support, resistance, setupType }, "INVALID_ENTRY");
  const swingHigh = [...highs].reverse().find((s) => s.price > entry)?.price ?? resistance;
  const buffer = Math.max(atr * 0.5, input.tick * 3, spread);
  let stopLoss = snap(Math.max(swingHigh, entry) + buffer, input.tick, "up");
  if (!(stopLoss > entry)) return fail({ ...base, atr, support, resistance, setupType, entry }, "INVALID_STOP");
  if (stopLoss - entry < atr * 0.4) return fail({ ...base, atr, support, resistance, setupType, entry, stopLoss }, "STOP_TOO_TIGHT");
  if ((stopLoss - entry) / entry > 0.06) return fail({ ...base, atr, support, resistance, setupType, entry, stopLoss }, "STOP_TOO_WIDE");
  const risk = stopLoss - entry;
  const nearestSupport = support;
  const nearestSwing = lows.find((s) => s.price === nearestSupport);
  const brokenThrough = isRecentConfirmedBreakdown(nearestSwing, candles, mark, atr);
  // A deeper target requires this setup to be a valid retest of a recent, unreclaimed breakdown.
  const deeperSupport = setupType === "breakdown_retest" && brokenThrough
    ? supportsBelow.filter((price) => price < nearestSupport! && !isRecentConfirmedBreakdown(lows.find((s) => s.price === price), candles, mark, atr)).sort((a, b) => b - a)[0] ?? null
    : null;
  const viableSupport = deeperSupport ?? nearestSupport;
  if (!viableSupport || !(viableSupport < entry)) return fail({ ...base, atr, support, resistance, setupType, entry, stopLoss }, "NO_REALISTIC_SUPPORT");
  const takeProfit = snap(viableSupport, input.tick, "down");
  if (!(takeProfit > 0 && takeProfit < entry)) return fail({ ...base, atr, support: viableSupport, resistance, setupType, entry, stopLoss }, "TARGET_BLOCKED_BY_SUPPORT");
  if (!deeperSupport && entry - takeProfit < risk * 2) return fail({ ...base, atr, support: viableSupport, resistance, setupType, entry, stopLoss, takeProfit }, "TARGET_BLOCKED_BY_SUPPORT");

  const reward = entry - takeProfit;
  const fee = entry * feeRate * 2;
  const slip = Math.max(spread, input.tick);
  const netRisk = risk + fee / 2 + slip / 2;
  const netReward = reward - fee / 2 - slip / 2;
  const grossRR = reward / risk;
  const netRR = netReward / netRisk;
  const telemetry: SetupTelemetry = {
    symbol: input.symbol,
    setupType,
    direction: "bearish",
    entry,
    stopLoss,
    takeProfit,
    riskPct: Number(((risk / entry) * 100).toFixed(2)),
    rewardPct: Number(((reward / entry) * 100).toFixed(2)),
    grossRR: Number(grossRR.toFixed(2)),
    netRR: Number(netRR.toFixed(2)),
    atr,
    support: viableSupport,
    resistance,
    confirmation: `${setupType}; rsi ${rsi?.toFixed(1) ?? "n/a"}`,
    qualified: netRR >= 2,
    reason: netRR >= 2 ? "QUALIFIED" : "NET_RR_BELOW_2",
  };
  if (netRR < 2) return fail(telemetry, "NET_RR_BELOW_2");
  return { ok: true, telemetry };
}

export function netRewardToRisk(entry: number, stopLoss: number, takeProfit: number, feeRate = 0.0005, slippage = 0): number {
  const risk = stopLoss - entry;
  const reward = entry - takeProfit;
  if (!(risk > 0) || !(reward > 0)) return 0;
  const fee = entry * feeRate * 2;
  return (reward - fee / 2 - slippage / 2) / (risk + fee / 2 + slippage / 2);
}
