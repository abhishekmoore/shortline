import { DeltaClient, DeltaProduct } from "../delta/client.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import crypto from "crypto";

export interface TradePlan {
  symbol: string;
  productId: number;
  side: "SHORT";
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  quantity: number;
  leverage: number;
  allocatedMargin: number;
  notional: number;
  estimatedRisk: number;
  clientOrderId: string;
}

export class TradePlanner {
  constructor(private client: DeltaClient) {}

  async plan(
    symbol: string,
    productId: number,
    entryPrice: number,
    atr: number,
    availableBalance: number,
    product?: DeltaProduct | null
  ): Promise<TradePlan | null> {
    if (!entryPrice || availableBalance <= 0) return null;

    const allocatedMargin = availableBalance * config.MAX_MARGIN_FRACTION;
    const leverage = Math.min(config.DEFAULT_LEVERAGE, product?.max_leverage ?? config.MAX_LEVERAGE);
    const notional = allocatedMargin * leverage;

    let quantity = notional / entryPrice;

    const precision = product?.quantity_precision ?? 0;
    const minSize = parseFloat(product?.minimum_order_size || "1");
    const factor = Math.pow(10, precision);
    quantity = Math.floor(quantity * factor) / factor;
    if (precision === 0) quantity = Math.floor(quantity);

    if (quantity < minSize) {
      logger.warn({ symbol, quantity, minSize }, "Calculated quantity below minimum");
      return null;
    }

    const stopLoss = entryPrice + (atr || entryPrice * 0.015) * 1.5;
    const takeProfit = entryPrice - (atr || entryPrice * 0.015) * 2.5;

    const estimatedRisk = Math.abs(stopLoss - entryPrice) * quantity;

    return {
      symbol,
      productId,
      side: "SHORT",
      entryPrice,
      stopLoss: Number(stopLoss.toFixed(product?.price_precision ?? 4)),
      takeProfit: Number(takeProfit.toFixed(product?.price_precision ?? 4)),
      quantity,
      leverage,
      allocatedMargin: Number(allocatedMargin.toFixed(2)),
      notional: Number(notional.toFixed(2)),
      estimatedRisk: Number(estimatedRisk.toFixed(2)),
      clientOrderId: `sl-${crypto.randomUUID().slice(0, 12)}`,
    };
  }
}
