import { DeltaClient, DeltaProduct } from "../delta/client.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { sizePosition } from "./sizing.js";
import crypto from "crypto";
import { analyzeShortSetup, Candle, SetupTelemetry } from "./setup.js";
import { evaluateScalp } from "./scalp.js";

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
  setup?: SetupTelemetry;
}

export type PlanResult = { ok: true; plan: TradePlan } | { ok: false; reason: string };

export function snapToTick(price: number, tick: number, direction: "up" | "down"): number {
  if (!Number.isFinite(price) || !Number.isFinite(tick) || tick <= 0) return price;
  const steps = direction === "up" ? Math.ceil(price / tick - 1e-12) : Math.floor(price / tick + 1e-12);
  const decimals = Math.min(12, (tick.toString().split(".")[1] || "").length);
  return Number((steps * tick).toFixed(decimals));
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
    equity?: number,
    context?: { candles15m: Candle[]; candles1m?: Candle[]; candles5m?: Candle[]; candles1h?: Candle[]; candles4h?: Candle[]; bid: number; ask: number; mark: number; nowSec: number; volume24h?: number | null }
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

    const tick = parseFloat(product.tick_size || "");
    if (context?.candles1m?.length && context?.candles5m?.length) {
      const scalp = evaluateScalp({
        symbol,
        candles1m: context.candles1m,
        candles5m: context.candles5m,
        candles15m: context.candles15m,
        candles1h: context.candles1h,
        bid: context.bid || entryPrice,
        ask: context.ask || entryPrice,
        mark: context.mark || entryPrice,
        tick: Number.isFinite(tick) && tick > 0 ? tick : 0.0001,
        nowSec: context.nowSec,
        volume24h: context.volume24h,
      });
      if (!scalp.ok) {
        logger.warn({ symbol, reason: scalp.reason, telemetry: scalp.telemetry }, "Plan rejected by scalp engine");
        return { ok: false, reason: scalp.reason };
      }
      const stopLoss = scalp.telemetry.stopLoss!;
      const takeProfit = scalp.telemetry.takeProfit!;
      const qualifiedEntry = scalp.telemetry.entry || entryPrice;
      const estimatedRisk = Math.abs(stopLoss - qualifiedEntry) * sized.quantity * contractValue;
      return { ok: true, plan: { symbol, productId, side: "SHORT", entryPrice: qualifiedEntry, stopLoss, takeProfit, quantity: sized.quantity, leverage: sized.leverage, allocatedMargin: sized.actualMargin, notional: sized.actualNotional, estimatedRisk: Number(estimatedRisk.toFixed(2)), clientOrderId: `sl-${crypto.randomUUID().slice(0, 12)}`, setup: scalp.telemetry as unknown as SetupTelemetry } as TradePlan };
    }
    if (!context?.candles15m?.length) return { ok: false, reason: "MARKET_STRUCTURE_DATA_REQUIRED" };
    const setup = analyzeShortSetup({
      symbol,
      candles15m: context.candles15m,
      candles1h: context.candles1h,
      candles4h: context.candles4h,
      bid: context.bid || entryPrice,
      ask: context.ask || entryPrice,
      mark: context.mark || entryPrice,
      tick: Number.isFinite(tick) && tick > 0 ? tick : 0.0001,
      nowSec: context.nowSec,
    });
    if (!setup.ok) {
      logger.warn({ symbol, reason: setup.reason, telemetry: setup.telemetry }, "Plan rejected by setup qualification");
      return { ok: false, reason: setup.reason };
    }
    const stopLoss = setup.telemetry.stopLoss!;
    const takeProfit = setup.telemetry.takeProfit!;
    const qualifiedEntry = setup.telemetry.entry || entryPrice;
    const estimatedRisk = Math.abs(stopLoss - qualifiedEntry) * sized.quantity * contractValue;
    let fundingRate: number | null = null;
    try {
      const ticker = await this.client.getTicker(symbol);
      const rawFunding = ticker?.funding_rate ?? ticker?.result?.funding_rate;
      const parsedFunding = Number(rawFunding);
      if (rawFunding !== undefined && rawFunding !== null && Number.isFinite(parsedFunding)) fundingRate = parsedFunding;
    } catch (error) {
      logger.warn({ symbol, error }, "Funding rate lookup failed");
    }
    if (fundingRate === null) return { ok: false, reason: "FUNDING_RATE_UNAVAILABLE" };
    const exitFee = takeProfit * sized.quantity * contractValue * 0.0005;
    const entryFee = qualifiedEntry * sized.quantity * contractValue * 0.0005;
    const estimatedSlippage = Math.max(context.ask - context.bid, Number.isFinite(tick) && tick > 0 ? tick : 0.0001) * sized.quantity * contractValue;
    const adverseFunding = Math.max(0, -fundingRate) * sized.actualNotional;
    const estimatedNetProfit = (qualifiedEntry - takeProfit) * sized.quantity * contractValue - entryFee - exitFee - estimatedSlippage - adverseFunding;
    const estimatedMarginRoi = sized.actualMargin > 0 ? estimatedNetProfit / sized.actualMargin * 100 : -Infinity;
    if (estimatedMarginRoi < 2) {
      logger.warn({ symbol, estimatedMarginRoi, fundingRate, estimatedNetProfit, allocatedMargin: sized.actualMargin }, "Plan rejected: target cannot deliver 2% net margin ROI");
      return { ok: false, reason: "NET_MARGIN_ROI_BELOW_2" };
    }

    return {
      ok: true,
      plan: {
        symbol,
        productId,
        side: "SHORT",
        entryPrice: qualifiedEntry,
        stopLoss,
        takeProfit,
        quantity: sized.quantity,
        leverage: sized.leverage,
        allocatedMargin: sized.actualMargin,
        notional: sized.actualNotional,
        estimatedRisk: Number(estimatedRisk.toFixed(2)),
        clientOrderId: `sl-${crypto.randomUUID().slice(0, 12)}`,
        setup: { ...setup.telemetry, reason: "QUALIFIED_FOR_2PCT_NET_MARGIN_ROI" },
      } as TradePlan,
    };
  }
}
