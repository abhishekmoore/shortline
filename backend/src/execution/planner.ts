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

export type PlanResult = { ok: true; plan: TradePlan } | { ok: false; reason: string };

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
  ): Promise<PlanResult> {
    const walletEquity = equity && equity > 0 ? equity : availableBalance;
    if (!product) return { ok: false, reason: "PRODUCT_LOOKUP_FAILED" };
    const contractValue = parseFloat(product.contract_value || "");
    if (!Number.isFinite(contractValue) || contractValue <= 0) return { ok: false, reason: "INVALID_CONTRACT_VALUE" };
    const minRaw = product.minimum_order_size;
    const minSize = minRaw == null || minRaw === "" ? 1 : parseFloat(minRaw);
    if (!Number.isFinite(minSize) || minSize <= 0) return { ok: false, reason: "INVALID_MINIMUM_ORDER_SIZE" };
    const precisionRaw = product.quantity_precision;
    const quantityPrecision = precisionRaw == null ? 0 : precisionRaw;
    if (!Number.isInteger(quantityPrecision) || quantityPrecision < 0) return { ok: false, reason: "INVALID_QUANTITY_PRECISION" };
    const sized = sizePosition({
      equity: walletEquity,
      available: availableBalance,
      entryPrice,
      leverage: Math.min(config.DEFAULT_LEVERAGE, product.max_leverage ?? config.MAX_LEVERAGE),
      marginFraction: config.MAX_MARGIN_FRACTION,
      contractValue,
      minSize,
      quantityPrecision,
    });
    if (!sized.ok) {
      logger.warn({ symbol, reason: sized.reason, contractValue }, "Plan rejected by allocation cap");
      return { ok: false, reason: sized.reason || "ALLOCATION_REJECTED" };
    }

    const stopLoss = entryPrice + (atr || entryPrice * 0.015) * 1.5;
    const takeProfit = entryPrice - (atr || entryPrice * 0.015) * 2.5;
    const estimatedRisk = Math.abs(stopLoss - entryPrice) * sized.quantity * contractValue;

    return {
      ok: true,
      plan: {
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
      },
    };
  }
}
