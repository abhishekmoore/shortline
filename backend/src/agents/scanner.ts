import { BaseAgent } from "./base.js";
import { DeltaClient } from "../delta/client.js";
import { ProductDiscovery } from "../delta/discovery.js";
import { ema, rsi, atr } from "../indicators.js";
import { recordActivity } from "../activity.js";

export function scannerEmaValues(closes: number[]) {
  return { ema20: ema(closes, 20).at(-1), ema50: ema(closes, 50).at(-1) };
}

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
        const candles = await this.client.getCandles(p.symbol, "5m", now - 12 * 60 * 60, now);
        const ticker = await this.client.getTicker(p.symbol).catch(() => ({}));
        await new Promise((r) => setTimeout(r, 250));
        if (!candles || candles.length < 50) {
          this.symbolProgress.push({ symbol: p.symbol, outcome: "SKIPPED", reason: "INSUFFICIENT_CANDLES" });
          recordActivity({ severity: "info", component: this.name, symbol: p.symbol, message: "skipped symbol", details: { reason: "INSUFFICIENT_CANDLES" } });
          continue;
        }

        const closes = candles.map((c: any) => parseFloat(c.close));
        const highs = candles.map((c: any) => parseFloat(c.high));
        const lows = candles.map((c: any) => parseFloat(c.low));
        const volumes = candles.map((c: any) => parseFloat(c.volume || "0"));
        const { ema20, ema50 } = scannerEmaValues(closes);
        const rsi14 = rsi(closes, 14).at(-1);
        const atrVal = atr(highs, lows, closes).at(-1);
        const last = closes.at(-1) ?? 0;
        const prev = closes.at(-4) ?? last;
        const recentHigh = Math.max(...highs.slice(-12));
        const drop = recentHigh > 0 ? (recentHigh - last) / recentHigh : 1;
        const avgVol = volumes.slice(-11, -1).reduce((s: number, v: number) => s + v, 0) / 10;
        const volExpand = avgVol > 0 ? (volumes.at(-1) || 0) / avgVol : 0;
        const early = last < prev && drop < 0.012 && volExpand >= 1.1;
        const bearishTrend = ema20 !== undefined && ema50 !== undefined && ema20 < ema50 && last < ema20;
        const bearishMomentum = last < prev && (rsi14 ?? 50) < 55;
        const trendScore = bearishTrend ? 48 : 0;
        const momentumScore = bearishMomentum ? 18 : 0;
        const volumeScore = Math.min(18, Math.max(0, volExpand) * 6);
        const volatilityScore = typeof atrVal === "number" && Number.isFinite(atrVal) && atrVal > 0 && last > 0
          ? Math.min(10, (atrVal / last) * 1000)
          : 0;
        const earlyScore = early ? 8 : 0;
        const score = trendScore + momentumScore + volumeScore + volatilityScore + earlyScore;
        const volume24h = Number(ticker?.volume ?? ticker?.turnover ?? ticker?.volume_24h ?? ticker?.result?.volume);

        ranked.push({ symbol: p.symbol, productId: p.id, score, ema20, ema50, rsi14, atr: atrVal, lastClose: last, volume24h: Number.isFinite(volume24h) ? volume24h : null, earlyMomentum: early });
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
