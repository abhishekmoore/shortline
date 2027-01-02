import { confirmBodyExpansion, heikinAshi } from "./heikinAshi.js";
import { normalizeCandles } from "./candles.js";

export function hasContinuity(last: number, pending: { time: number }[]) {
  let expected = last + 60;
  const seen = new Set<number>();
  for (const candle of pending) {
    const time = Number(candle.time);
    if (seen.has(time) || time !== expected) return false;
    seen.add(time);
    expected = time + 60;
  }
  return true;
}

export function rawOrderValid(candles: any[]) {
  if (!Array.isArray(candles)) return false;
  let previous = Number.NaN;
  let direction = 0;
  const seen = new Set<number>();
  for (const candle of candles) {
    const time = Number(candle?.time);
    if (!Number.isFinite(time) || seen.has(time)) return false;
    if (Number.isFinite(previous)) {
      const delta = time - previous;
      if (delta === 0) return false;
      const currentDirection = delta > 0 ? 1 : -1;
      // Accept consistently ascending or descending responses, but reject
      // mixed order rather than silently repairing a malformed sequence.
      if (direction !== 0 && currentDirection !== direction) return false;
      direction = currentDirection;
    }
    seen.add(time);
    previous = time;
  }
  return true;
}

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
  persist: (row: any) => { inserted: boolean; processed: boolean };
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
      const normalized = normalizeCandles(raw, input.nowSec);
      if (!normalized.ok) {
        failed += 1;
        results.push({ symbol, accepted: false, reason: normalized.reason, retrieved: false });
        continue;
      }
      retrieved += 1;
      if (normalized.candles.length < 2) {
        results.push({ symbol, accepted: false, reason: "INSUFFICIENT_HISTORY", retrieved: true });
        continue;
      }
      const closed = normalized.candles;
      if (!closed.length) {
        results.push({ symbol, accepted: false, reason: "NO_FINALIZED_CANDLE", retrieved: true });
        continue;
      }
      latestFinalized = Math.max(latestFinalized, Number(closed[closed.length - 1].time));
      const last = input.lastProcessed.get(symbol);
      if (last == null) {
        const baseline = Number(closed[closed.length - 1].time);
        const saved = input.persist({ symbol, direction: "SKIP", referenceClose: closed[closed.length - 1].close, bodyRatio: null, status: "BASELINE", reason: "FIRST_START_BASELINE", candleTime: baseline });
        if (saved.processed) input.lastProcessed.set(symbol, baseline);
        results.push({ symbol, accepted: false, reason: "FIRST_START_BASELINE", candleTime: baseline, retrieved: true });
        continue;
      }
      const pending = closed.filter((c) => Number(c.time) > last);
      if (!pending.length) {
        noNew += 1;
        results.push({ symbol, accepted: false, reason: "NO_NEW_CANDLE", candleTime: Number(closed[closed.length - 1].time), retrieved: true });
        continue;
      }
      if (!hasContinuity(last, pending)) {
        const baseline = Number(closed[closed.length - 1].time);
        const saved = input.persist({ symbol, direction: "SKIP", referenceClose: closed[closed.length - 1].close, bodyRatio: null, status: "GAP", reason: "HISTORY_GAP", candleTime: baseline });
        if (saved.processed) input.lastProcessed.set(symbol, baseline);
        results.push({ symbol, accepted: false, reason: "HISTORY_GAP", candleTime: baseline, retrieved: true });
        continue;
      }
      const ha = heikinAshi(closed);
      for (const candle of pending) {
        const signalIndex = ha.findIndex((item) => item.time === candle.time);
        if (signalIndex < 0) continue;
        const signal = ha[signalIndex];
        const confirmation = confirmBodyExpansion(signal, ha[signalIndex - 1], 0.10);
        const reason = confirmation.direction === "SKIP"
          ? confirmation.reason
          : accepted >= input.maxActiveCycles ? "SCAN_CAPACITY_RESERVED" : "SIGNAL";
        const row = { symbol, direction: confirmation.direction, referenceClose: candle.close, bodyRatio: signal.bodyRatio, currentBody: confirmation.currentBody, previousBody: confirmation.previousBody, bodyExpansionRatio: confirmation.expansionRatio, status: reason === "SIGNAL" ? "SIGNAL" : "REJECTED", reason, candleTime: candle.time };
        const saved = input.persist(row);
        if (!saved.processed) continue;
        input.lastProcessed.set(symbol, candle.time);
        if (reason === "SIGNAL" && saved.inserted) accepted += 1;
        results.push({ ...row, accepted: reason === "SIGNAL" && saved.inserted, evaluated: saved.inserted, retrieved: true });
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
  if (input.noNew > 0 && input.noNew === input.retrieved) return "NO_NEW_CANDLE";
  if (!input.latestFinalized || input.nowSec - input.latestFinalized > threshold) return "STALE";
  return "FRESH";
}
