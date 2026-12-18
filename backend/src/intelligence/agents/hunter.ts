import type { Candle, Opportunity } from "../types.js";

const THRESHOLDS = [2, 3, 5, 8, 10];

export function discoverOpportunities(symbol: string, candles: Candle[], thresholds = THRESHOLDS): Opportunity[] {
  if (candles.length < 20) return [];
  const found: Opportunity[] = [];
  for (let i = 8; i < candles.length; i++) {
    const window = candles.slice(Math.max(0, i - 24), i);
    const high = window.reduce((best, c) => (c.high > best.high ? c : best), window[0]);
    const move = ((high.high - candles[i].close) / high.high) * 100;
    for (const threshold of thresholds) {
      if (move < threshold) continue;
      const already = found.some((o) => o.symbol === symbol && o.highTime === high.time && o.threshold === threshold);
      if (already) continue;
      const volume = candles[i].volume ?? null;
      found.push({
        symbol,
        threshold,
        movePct: Number(move.toFixed(2)),
        highTime: high.time,
        highPrice: high.high,
        detectTime: candles[i].time,
        detectPrice: candles[i].close,
        volume,
        dataAvailable: true,
      });
      break;
    }
  }
  return found;
}

export function earliestEntryIndex(candles: Candle[], highTime: number): number {
  const highIndex = candles.findIndex((c) => c.time === highTime);
  if (highIndex < 0) return -1;
  for (let i = highIndex + 1; i < candles.length; i++) {
    if (candles[i].close < candles[i].open) return i;
  }
  return -1;
}
