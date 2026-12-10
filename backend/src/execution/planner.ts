import { DeltaClient, DeltaProduct } from "../delta/client.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { sizePosition } from "./sizing.js";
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
    product?: DeltaProduct | null,
    equity?: number
  ): Promise<TradePlan | null> {
    const walletEquity = equity && equity > 0 ? equity : availableBalance;
    if (!product) {
      logger.warn({ symbol }, "Plan rejected — product lookup failed");
      return null;
    }
    const contractValue = parseFloat(product.contract_value || "");
    if (!Number.isFinite(contractValue) || contractValue <= 0) {
      logger.warn({ symbol, contractValue: product.contract_value }, "Plan rejected — invalid contract_value");
      return null;
    }
    const minSize = parseFloat(product.minimum_order_size || "");
    if (!Number.isFinite(minSize) || minSize <= 0) {
      logger.warn({ symbol, minimum: product.minimum_order_size }, "Plan rejected — invalid minimum order size");
      return null;
    }
    if (product.quantity_precision == null || !Number.isInteger(product.quantity_precision) || product.quantity_precision < 0) {
      logger.warn({ symbol, precision: product.quantity_precision }, "Plan rejected — invalid quantity precision");
      return null;
    }
    const sized = sizePosition({
      equity: walletEquity,
      available: availableBalance,
      entryPrice,
      leverage: Math.min(config.DEFAULT_LEVERAGE, product.max_leverage ?? config.MAX_LEVERAGE),
      marginFraction: config.MAX_MARGIN_FRACTION,
      contractValue,
      minSize,
      quantityPrecision: product.quantity_precision,
    });
    if (!sized.ok) {
      logger.warn({ symbol, reason: sized.reason, contractValue }, "Plan rejected by allocation cap");
      return null;
    }

    const stopLoss = entryPrice + (atr || entryPrice * 0.015) * 1.5;
    const takeProfit = entryPrice - (atr || entryPrice * 0.015) * 2.5;
    const estimatedRisk = Math.abs(stopLoss - entryPrice) * sized.quantity * contractValue;

    return {
      symbol,
      productId,
      side: "SHORT",
      entryPrice,
      stopLoss: Number(stopLoss.toFixed(product?.price_precision ?? 4)),
      takeProfit: Number(takeProfit.toFixed(product?.price_precision ?? 4)),
      quantity: sized.quantity,
      leverage: sized.leverage,
      allocatedMargin: sized.actualMargin,
      notional: sized.actualNotional,
      estimatedRisk: Number(estimatedRisk.toFixed(2)),
      clientOrderId: `sl-${crypto.randomUUID().slice(0, 12)}`,
    };
  }
}
