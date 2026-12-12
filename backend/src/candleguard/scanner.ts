import { lastFinalizedSignal } from "./heikinAshi.js";

export interface ScanResult {
  symbol: string;
  accepted: boolean;
  reason: string;
  direction?: "LONG" | "SHORT";
  referenceClose?: number;
  candleTime?: number;
}

export async function scanSymbols(input: {
  symbols: string[];
  nowSec: number;
  activeCycle: boolean;
  lastProcessed: Map<string, number>;
  getCandles: (symbol: string) => Promise<any[]>;
  delayMs?: number;
}): Promise<ScanResult[]> {
  const out: ScanResult[] = [];
  for (const symbol of input.symbols) {
    if (input.activeCycle) {
      out.push({ symbol, accepted: false, reason: "ACTIVE_CYCLE_EXISTS" });
      continue;
    }
    try {
      const candles = await input.getCandles(symbol);
      const signal = lastFinalizedSignal(Array.isArray(candles) ? candles : [], input.nowSec);
      if (!signal) {
        out.push({ symbol, accepted: false, reason: "NO_FINALIZED_SIGNAL" });
      } else if (input.lastProcessed.get(symbol) === signal.referenceTime) {
        out.push({ symbol, accepted: false, reason: "DUPLICATE_CANDLE" });
      } else if (signal.signal.direction === "SKIP") {
        input.lastProcessed.set(symbol, signal.referenceTime);
        out.push({ symbol, accepted: false, reason: "DOJI" });
      } else {
        input.lastProcessed.set(symbol, signal.referenceTime);
        out.push({ symbol, accepted: true, reason: "SIGNAL", direction: signal.signal.direction, referenceClose: signal.referenceClose, candleTime: signal.referenceTime });
      }
    } catch {
      out.push({ symbol, accepted: false, reason: "MARKET_DATA_FAILED" });
    }
    if (input.delayMs) await new Promise((resolve) => setTimeout(resolve, input.delayMs));
  }
  return out;
}
