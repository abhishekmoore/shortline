import { heikinAshi } from "./heikinAshi.js";

export function finalizedCandles(candles: any[], nowSec: number, timeframeSec = 60) {
  return (Array.isArray(candles) ? candles : [])
    .filter((c) => Number.isFinite(Number(c?.time)) && Number(c.time) + timeframeSec <= nowSec)
    .sort((a, b) => Number(a.time) - Number(b.time));
}

export async function scanOnce(input: {
  symbols: string[];
  nowSec: number;
  lastProcessed: Map<string, number>;
  maxActiveCycles: number;
  activeCount: number;
  getCandles: (symbol: string) => Promise<any[]>;
  persist: (symbol: string, candleTime: number, row: any) => void;
}) {
  const results: any[] = [];
  let accepted = input.activeCount;
  let latestFinalized = 0;
  let retrieved = 0;
  for (const symbol of input.symbols) {
    try {
      const raw = await input.getCandles(symbol);
      if (!Array.isArray(raw) || raw.length < 2) {
        results.push({ symbol, accepted: false, reason: "INSUFFICIENT_HISTORY", retrieved: true });
        continue;
      }
      retrieved += 1;
      const closed = finalizedCandles(raw, input.nowSec);
      if (!closed.length) {
        results.push({ symbol, accepted: false, reason: "NO_FINALIZED_CANDLE", retrieved: true });
        continue;
      }
      latestFinalized = Math.max(latestFinalized, Number(closed[closed.length - 1].time));
      const last = input.lastProcessed.get(symbol) || 0;
      const pending = closed.filter((c) => Number(c.time) > last);
      if (!pending.length) {
        results.push({ symbol, accepted: false, reason: "NO_NEW_CANDLE", candleTime: Number(closed[closed.length - 1].time), retrieved: true });
        continue;
      }
      if (last && Number(pending[0].time) - last > 60) {
        results.push({ symbol, accepted: false, reason: "HISTORY_GAP", candleTime: Number(pending[0].time), retrieved: true });
      }
      const ha = heikinAshi(closed);
      for (const candle of pending) {
        const signal = ha.find((item) => item.time === candle.time);
        if (!signal) continue;
        const reason = signal.direction === "SKIP" ? "SKIP" : accepted >= input.maxActiveCycles ? "ACTIVE_CYCLE_EXISTS" : "SIGNAL";
        const row = { symbol, direction: signal.direction, referenceClose: candle.close, bodyRatio: signal.bodyRatio, status: reason === "SIGNAL" ? "SIGNAL" : "REJECTED", reason, candleTime: candle.time };
        input.persist(symbol, candle.time, row);
        input.lastProcessed.set(symbol, candle.time);
        if (reason === "SIGNAL") accepted += 1;
        results.push({ ...row, accepted: reason === "SIGNAL", evaluated: true, retrieved: true });
      }
    } catch (error: any) {
      results.push({ symbol, accepted: false, reason: "MARKET_DATA_FAILED", error: error?.message || "failed", retrieved: false });
    }
  }
  return { results, latestFinalized, retrieved };
}

export function freshness(input: { retrieved: number; failed: number; latestFinalized: number; nowSec: number }) {
  if (input.retrieved === 0 || input.failed > 0 && input.retrieved === 0) return "STALE";
  if (!input.latestFinalized) return "STALE";
  return input.nowSec - input.latestFinalized <= 120 ? "FRESH" : "STALE";
}
