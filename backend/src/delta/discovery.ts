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

export class ProductDiscovery {
  constructor(private client: DeltaClient) {}

  async discoverEligibleFutures(): Promise<EligibleProduct[]> {
    const products = await this.client.getProducts();
    const eligible: EligibleProduct[] = [];

    for (const p of products) {
      if (this.isEligible(p)) {
        eligible.push(this.toEligible(p));
      }
    }

    logger.info({ count: eligible.length }, "Eligible futures discovered");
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
