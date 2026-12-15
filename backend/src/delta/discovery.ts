import { DeltaClient, DeltaProduct } from "./client.js";
import { config } from "../config.js";
import { logger } from "../logger.js";

export interface EligibleProduct {
  id: number;
  symbol: string;
  contractType: string;
  tickSize: number;
  minOrderSize: number;
  quantityPrecision: number;
  pricePrecision: number;
  maxLeverage: number;
}

/** Strict 24h USD turnover minimum. Delta ticker field is turnover_usd, not contract volume. */
export const MIN_24H_TURNOVER_USD = 900_000;

export function passesTurnoverFilter(ticker: { turnover_usd?: unknown } | null | undefined): boolean {
  if (!ticker || typeof ticker !== "object") return false;
  const raw = ticker.turnover_usd;
  if (typeof raw !== "number" && typeof raw !== "string") return false;
  if (typeof raw === "string" && raw.trim() === "") return false;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) && n > MIN_24H_TURNOVER_USD;
}

export class ProductDiscovery {
  constructor(private client: DeltaClient) {}

  async discoverEligibleFutures(): Promise<EligibleProduct[]> {
    const products = await this.client.getProducts();
    let tickers: unknown;
    try {
      tickers = await this.client.getTickers();
    } catch (err) {
      logger.error({ err }, "ticker fetch failed; no symbols eligible");
      return [];
    }
    if (!Array.isArray(tickers)) {
      logger.error("ticker response is not an array; no symbols eligible");
      return [];
    }

    const bySymbol = new Map<string, { turnover_usd?: unknown }>();
    for (const t of tickers) {
      if (t && typeof t === "object" && typeof (t as { symbol?: unknown }).symbol === "string") {
        bySymbol.set((t as { symbol: string }).symbol, t as { turnover_usd?: unknown });
      }
    }

    const eligible: EligibleProduct[] = [];
    let rejectedTurnover = 0;
    for (const p of products) {
      if (!this.isEligible(p)) continue;
      if (!passesTurnoverFilter(bySymbol.get(p.symbol))) {
        rejectedTurnover += 1;
        continue;
      }
      eligible.push(this.toEligible(p));
    }

    logger.info({ count: eligible.length, rejectedTurnover }, "Eligible futures discovered");
    return eligible;
  }

  private isEligible(p: DeltaProduct): boolean {
    if (config.EXCLUDED_SYMBOLS.includes(p.symbol)) return false;
    if (p.contract_type !== "perpetual_futures" && p.contract_type !== "futures") return false;
    if (p.state !== "live" && p.trading_status !== "operational") return false;
    return true;
  }

  private toEligible(p: DeltaProduct): EligibleProduct {
    return {
      id: p.id,
      symbol: p.symbol,
      contractType: p.contract_type,
      tickSize: parseFloat(p.tick_size || "0.1"),
      minOrderSize: parseFloat(p.minimum_order_size || "1"),
      quantityPrecision: p.quantity_precision ?? 0,
      pricePrecision: p.price_precision ?? 2,
      maxLeverage: p.max_leverage ?? config.MAX_LEVERAGE,
    };
  }
}
