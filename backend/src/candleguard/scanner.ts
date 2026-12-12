import { lastFinalizedSignal } from "./heikinAshi.js";

export async function scanOnce(input: {
  symbols: string[];
  nowSec: number;
  lastProcessed: Map<string, number>;
  activeCycle: boolean;
  getCandles: (symbol: string) => Promise<any[]>;
}) {
  const results = [];
  for (const symbol of input.symbols) {
    try {
      const candles = await input.getCandles(symbol);
      const signal = lastFinalizedSignal(Array.isArray(candles) ? candles : [], input.nowSec);
      if (!signal) {
        results.push({ symbol, accepted: false, reason: "NO_FINALIZED_CANDLE" });
        continue;
      }
      if (input.lastProcessed.get(symbol) === signal.referenceTime) {
        results.push({ symbol, accepted: false, reason: "DUPLICATE_CANDLE", candleTime: signal.referenceTime });
        continue;
      }
      input.lastProcessed.set(symbol, signal.referenceTime);
      if (signal.signal.direction === "SKIP") {
        results.push({ symbol, accepted: false, reason: "SKIP", direction: "SKIP", referenceClose: signal.referenceClose, candleTime: signal.referenceTime });
      } else if (input.activeCycle) {
        results.push({ symbol, accepted: false, reason: "ACTIVE_CYCLE_EXISTS", direction: signal.signal.direction, referenceClose: signal.referenceClose, candleTime: signal.referenceTime });
      } else {
        results.push({ symbol, accepted: true, reason: "SIGNAL", direction: signal.signal.direction, referenceClose: signal.referenceClose, candleTime: signal.referenceTime });
      }
    } catch (error: any) {
      results.push({ symbol, accepted: false, reason: "MARKET_DATA_FAILED", error: error?.message || "failed" });
    }
  }
  return results;
}
