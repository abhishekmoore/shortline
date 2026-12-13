export interface Ohlc {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  finalized?: boolean;
}

export interface HaCandle extends Ohlc {
  bodyRatio: number;
  direction: "LONG" | "SHORT" | "SKIP";
}

export function heikinAshi(candles: Ohlc[]): HaCandle[] {
  const out: HaCandle[] = [];
  for (const c of candles) {
    const prev = out[out.length - 1];
    const haClose = (c.open + c.high + c.low + c.close) / 4;
    const haOpen = prev ? (prev.open + prev.close) / 2 : (c.open + c.close) / 2;
    const haHigh = Math.max(c.high, haOpen, haClose);
    const haLow = Math.min(c.low, haOpen, haClose);
    const range = haHigh - haLow;
    const bodyRatio = range > 0 ? Math.abs(haClose - haOpen) / range : 0;
    const direction = haClose > haOpen ? "LONG" : haClose < haOpen ? "SHORT" : "SKIP";
    out.push({ time: c.time, open: haOpen, high: haHigh, low: haLow, close: haClose, bodyRatio, direction, finalized: c.finalized !== false });
  }
  return out;
}

export function lastFinalizedSignal(actual: Ohlc[], nowSec: number, timeframeSec = 60) {
  const closed = actual.filter((c) => c.time + timeframeSec <= nowSec);
  if (closed.length < 2) return null;
  const ha = heikinAshi(closed);
  const signal = ha[ha.length - 1];
  const reference = closed[closed.length - 1];
  return { signal, referenceClose: reference.close, referenceTime: reference.time };
}

export interface HaExpansionResult {
  direction: "LONG" | "SHORT" | "SKIP";
  currentBody: number;
  previousBody: number;
  expansionRatio: number | null;
  reason: "BODY_EXPANSION" | "BODY_NOT_EXPANDED" | "INSUFFICIENT_HISTORY" | "NO_DIRECTION";
}

/** Require a finalized HA body at least minExpansion (10% by default) larger than its predecessor. */
export function confirmBodyExpansion(
  current: HaCandle,
  previous: HaCandle | undefined,
  minExpansion = 0.10,
): HaExpansionResult {
  const currentBody = Math.abs(current.close - current.open);
  const previousBody = previous ? Math.abs(previous.close - previous.open) : 0;
  if (current.direction === "SKIP") {
    return { direction: "SKIP", currentBody, previousBody, expansionRatio: null, reason: "NO_DIRECTION" };
  }
  if (!previous) {
    return { direction: "SKIP", currentBody, previousBody, expansionRatio: null, reason: "INSUFFICIENT_HISTORY" };
  }
  if (!Number.isFinite(minExpansion) || minExpansion < 0) throw new Error("MIN_BODY_EXPANSION_INVALID");
  if (current.finalized === false || previous.finalized === false) {
    return { direction: "SKIP", currentBody, previousBody, expansionRatio: null, reason: "INSUFFICIENT_HISTORY" };
  }
  // Floating-point subtraction can put an exact 10% boundary infinitesimally below
  // the threshold (for example 12.2 - 10). Use a scale-aware epsilon so the
  // configured boundary is inclusive without admitting meaningfully smaller bodies.
  const requiredBody = previousBody * (1 + minExpansion);
  const tolerance = Math.max(1, Math.abs(requiredBody), Math.abs(currentBody)) * 1e-12;
  const expanded = previousBody > 0
    ? currentBody + tolerance >= requiredBody
    : currentBody > 0;
  const expansionRatio = previousBody > 0 ? currentBody / previousBody : null;
  return expanded
    ? { direction: current.direction, currentBody, previousBody, expansionRatio, reason: "BODY_EXPANSION" }
    : { direction: "SKIP", currentBody, previousBody, expansionRatio, reason: "BODY_NOT_EXPANDED" };
}
