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
  persist: (row: any) => void;
}) {
  const results: any[] = [];
  let accepted = input.activeCount;
  let latestFinalized = 0;
  let retrieved = 0;
  let failed = 0;
  let noNew = 0;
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
      const last = input.lastProcessed.get(symbol);
      if (last == null) {
        const baseline = Number(closed[closed.length - 1].time);
        input.persist({ symbol, direction: "SKIP", referenceClose: closed[closed.length - 1].close, bodyRatio: null, status: "BASELINE", reason: "FIRST_START_BASELINE", candleTime: baseline });
        input.lastProcessed.set(symbol, baseline);
        results.push({ symbol, accepted: false, reason: "FIRST_START_BASELINE", candleTime: baseline, retrieved: true });
        continue;
      }
      const pending = closed.filter((c) => Number(c.time) > last);
      if (!pending.length) {
        noNew += 1;
        results.push({ symbol, accepted: false, reason: "NO_NEW_CANDLE", candleTime: Number(closed[closed.length - 1].time), retrieved: true });
        continue;
      }
      if (Number(pending[0].time) - last > 60) results.push({ symbol, accepted: false, reason: "HISTORY_GAP", candleTime: Number(pending[0].time), retrieved: true });
      const ha = heikinAshi(closed);
      for (const candle of pending) {
        const signal = ha.find((item) => item.time === candle.time);
        if (!signal) continue;
        const reason = signal.direction === "SKIP" ? "SKIP" : accepted >= input.maxActiveCycles ? "ACTIVE_CYCLE_EXISTS" : "SIGNAL";
        const row = { symbol, direction: signal.direction, referenceClose: candle.close, bodyRatio: signal.bodyRatio, status: reason === "SIGNAL" ? "SIGNAL" : "REJECTED", reason, candleTime: candle.time };
        input.persist(row);
        input.lastProcessed.set(symbol, candle.time);
        if (reason === "SIGNAL") accepted += 1;
        results.push({ ...row, accepted: reason === "SIGNAL", evaluated: true, retrieved: true });
      }
    } catch (error: any) {
      failed += 1;
      results.push({ symbol, accepted: false, reason: "MARKET_DATA_FAILED", error: error?.message || "failed", retrieved: false });
    }
  }
  return { results, latestFinalized, retrieved, failed, noNew };
}

export function freshness(input: { retrieved: number; failed: number; noNew: number; latestFinalized: number; nowSec: number; thresholdSec?: number }) {
  const threshold = input.thresholdSec ?? 120;
  if (input.retrieved === 0) return "STALE";
  if (input.failed > 0) return "PARTIAL";
  if (input.noNew === input.retrieved) return "NO_NEW_CANDLE";
  if (!input.latestFinalized || input.nowSec - input.latestFinalized > threshold) return "STALE";
  return "FRESH";
}
