import { BaseAgent } from "./base.js";
import { DeltaClient } from "../delta/client.js";
import { ProductDiscovery } from "../delta/discovery.js";
import { ema, rsi, macd, atr } from "../indicators.js";
import { recordActivity } from "../activity.js";

export class ScannerAgent extends BaseAgent {
  name = "MarketScanner";
  private discovery: ProductDiscovery;
  symbolProgress: { symbol: string; outcome: string; reason?: string }[] = [];

  constructor(private client: DeltaClient) {
    super();
    this.discovery = new ProductDiscovery(client);
  }

  async run() {
    this.begin("discovering eligible futures");
    const products = await this.discovery.discoverEligibleFutures();
    const ranked: any[] = [];
    this.symbolProgress = [];

    for (const p of products.slice(0, 20)) {
      this.symbol = p.symbol;
      this.activity = `evaluating ${p.symbol}`;
      try {
        const now = Math.floor(Date.now() / 1000);
        const candles = await this.client.getCandles(p.symbol, "15m", now - 2 * 24 * 60 * 60, now);
        await new Promise((r) => setTimeout(r, 1000));
        if (!candles || candles.length < 50) {
          this.symbolProgress.push({ symbol: p.symbol, outcome: "SKIPPED", reason: "INSUFFICIENT_CANDLES" });
          recordActivity({ severity: "info", component: this.name, symbol: p.symbol, message: "skipped symbol", details: { reason: "INSUFFICIENT_CANDLES" } });
          continue;
        }

        const closes = candles.map((c: any) => parseFloat(c.close));
        const highs = candles.map((c: any) => parseFloat(c.high));
        const lows = candles.map((c: any) => parseFloat(c.low));
        const ema20 = ema(closes, 20).at(-1);
        const ema50 = ema(closes, 50).at(-1);
        const rsi14 = rsi(closes, 14).at(-1);
        macd(closes);
        const atrVal = atr(highs, lows, closes).at(-1);
        const bearish = ema20 && ema50 && ema20 < ema50 && (rsi14 ?? 50) < 50;
        const score = bearish ? 70 + (50 - (rsi14 ?? 50)) : 30;

        ranked.push({ symbol: p.symbol, productId: p.id, score, ema20, ema50, rsi14, atr: atrVal, lastClose: closes.at(-1) });
        this.symbolProgress.push({ symbol: p.symbol, outcome: "EVALUATED" });
      } catch (e) {
        const reason = e instanceof Error ? e.message : String(e);
        this.symbolProgress.push({ symbol: p.symbol, outcome: "ERROR", reason });
        recordActivity({ severity: "warn", component: this.name, symbol: p.symbol, message: "scanner skipped symbol", details: { reason } });
      }
    }

    ranked.sort((a, b) => b.score - a.score);
    this.complete({ count: ranked.length, top: ranked[0]?.symbol ?? null, progress: this.symbolProgress }, `scanner completed ${ranked.length} symbols`, ranked[0]?.symbol);
    return ranked;
  }
}
