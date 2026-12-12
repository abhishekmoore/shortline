export const TIMEFRAME_SEC = 60;

export function candleValid(c: any): boolean {
  const nums = ["open", "high", "low", "close"].map((k) => Number(c?.[k]));
  const time = Number(c?.time);
  if (!Number.isFinite(time) || nums.some((n) => !Number.isFinite(n))) return false;
  const [open, high, low, close] = nums;
  return high >= open && high >= close && low <= open && low <= close && high >= low;
}

export function orderDirection(candles: any[]): "ASC" | "DESC" | "MIXED" | "INVALID" {
  const times = candles.map((c) => Number(c?.time));
  if (times.some((t) => !Number.isFinite(t))) return "INVALID";
  if (new Set(times).size !== times.length) return "INVALID";
  const asc = times.every((t, i) => i === 0 || t > times[i - 1]);
  const desc = times.every((t, i) => i === 0 || t < times[i - 1]);
  if (asc) return "ASC";
  if (desc) return "DESC";
  return "MIXED";
}

export function normalizeCandles(candles: any[], nowSec: number) {
  if (!Array.isArray(candles)) return { ok: false, reason: "INVALID_CANDLE", candles: [] };
  const direction = orderDirection(candles);
  if (direction === "MIXED" || direction === "INVALID") return { ok: false, reason: direction === "MIXED" ? "CANDLE_ORDER_INVALID" : "INVALID_TIMESTAMP", candles: [] };
  const ordered = direction === "DESC" ? [...candles].reverse() : [...candles];
  if (ordered.some((c) => c.finalized === false)) return { ok: false, reason: "UNFINALIZED_CANDLE", candles: [] };
  if (ordered.some((c) => !candleValid(c))) return { ok: false, reason: "INVALID_CANDLE", candles: [] };
  const closed = ordered.filter((c) => Number(c.time) + TIMEFRAME_SEC <= nowSec);
  return { ok: true, reason: "OK", candles: closed };
}
