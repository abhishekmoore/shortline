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
