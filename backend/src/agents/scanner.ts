import { BaseAgent } from "./base.js";
import { DeltaClient } from "../delta/client.js";
import { ProductDiscovery } from "../delta/discovery.js";
import { ema, rsi, macd, atr } from "../indicators.js";
import { logger } from "../logger.js";

export class ScannerAgent extends BaseAgent {
  name = "MarketScanner";
  private discovery: ProductDiscovery;

  constructor(private client: DeltaClient) {
    super();
    this.discovery = new ProductDiscovery(client);
  }

  async run() {
    const products = await this.discovery.discoverEligibleFutures();
    const ranked: any[] = [];

    for (const p of products.slice(0, 20)) { // limit for speed in early stage
      try {
        const candles = await this.client.getCandles(p.symbol, "15m");
        if (!candles || candles.length < 50) continue;

        const closes = candles.map((c: any) => parseFloat(c.close));
        const highs = candles.map((c: any) => parseFloat(c.high));
        const lows = candles.map((c: any) => parseFloat(c.low));

        const ema20 = ema(closes, 20).at(-1);
        const ema50 = ema(closes, 50).at(-1);
        const rsi14 = rsi(closes, 14).at(-1);
        const macdResult = macd(closes);
        const atrVal = atr(highs, lows, closes).at(-1);

        const bearish = ema20 && ema50 && ema20 < ema50 && (rsi14 ?? 50) < 50;
        const score = bearish ? 70 + (50 - (rsi14 ?? 50)) : 30;

        ranked.push({
          symbol: p.symbol,
          productId: p.id,
          score,
          ema20,
          ema50,
          rsi14,
          atr: atrVal,
          lastClose: closes.at(-1),
        });
      } catch (e) {
        logger.warn({ symbol: p.symbol, err: e }, "Scanner skipped symbol");
      }
    }

    ranked.sort((a, b) => b.score - a.score);
    logger.info({ top: ranked[0]?.symbol, count: ranked.length }, "Scanner completed");
    return ranked;
  }
}
