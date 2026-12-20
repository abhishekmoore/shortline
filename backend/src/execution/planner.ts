import { DeltaClient, DeltaProduct } from "../delta/client.js";
import { config } from "../config.js";
import { logger } from "../logger.js";
import { sizePosition } from "./sizing.js";
import crypto from "crypto";
import type { Candle, SetupTelemetry } from "./setup.js";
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
    _atr: number,
    availableBalance: number,
    product?: DeltaProduct | null,
    equity?: number,
    context?: {
      candles15m: Candle[];
      candles1m?: Candle[];
      candles5m?: Candle[];
      candles1h?: Candle[];
      bid: number;
      ask: number;
      mark: number;
      nowSec: number;
      volume24h?: number | null;
    },
  ): Promise<PlanResult> {
    const walletEquity = equity && equity > 0 ? equity : availableBalance;
    if (!product) return { ok: false, reason: "PRODUCT_LOOKUP_FAILED" };
    const contractValue = Number(product.contract_value);
    if (!Number.isFinite(contractValue) || contractValue <= 0) return { ok: false, reason: "INVALID_CONTRACT_VALUE" };
    const minSize = product.minimum_order_size == null || product.minimum_order_size === "" ? 1 : Number(product.minimum_order_size);
    if (!Number.isFinite(minSize) || minSize <= 0) return { ok: false, reason: "INVALID_MINIMUM_ORDER_SIZE" };
    const quantityPrecision = product.quantity_precision ?? 0;
    if (!Number.isInteger(quantityPrecision) || quantityPrecision < 0) return { ok: false, reason: "INVALID_QUANTITY_PRECISION" };
    const tick = Number(product.tick_size);
    if (!Number.isFinite(tick) || tick <= 0) return { ok: false, reason: "INVALID_TICK_SIZE" };
    if (!context?.candles1m?.length || !context?.candles5m?.length) return { ok: false, reason: "SCALP_DATA_REQUIRED" };

    const scalp = evaluateScalp({
      symbol,
      candles1m: context.candles1m,
      candles5m: context.candles5m,
      candles15m: context.candles15m,
      candles1h: context.candles1h,
      bid: context.bid,
      ask: context.ask,
      mark: context.mark,
      tick,
      nowSec: context.nowSec,
      feeRate: config.ESTIMATED_TAKER_FEE_RATE,
      slippageRate: config.ESTIMATED_SLIPPAGE_RATE,
      minNetProfitPct: config.SCALP_MIN_NET_PROFIT_PCT,
      volume24h: context.volume24h,
    });
    if (!scalp.ok) {
      logger.warn({ symbol, reason: scalp.reason, telemetry: scalp.telemetry }, "Plan rejected by scalp engine");
      return { ok: false, reason: scalp.reason };
    }

    const qualifiedEntry = scalp.telemetry.entry!;
    const stopLoss = scalp.telemetry.stopLoss!;
    const takeProfit = scalp.telemetry.takeProfit!;
    let fundingRate: number;
    try {
      const ticker = await this.client.getTicker(symbol);
      const rawFunding = ticker?.funding_rate ?? ticker?.result?.funding_rate;
      fundingRate = Number(rawFunding);
      if (rawFunding == null || !Number.isFinite(fundingRate)) throw new Error("FUNDING_RATE_UNAVAILABLE");
    } catch (error) {
      logger.warn({ symbol, error }, "Funding rate lookup failed");
      return { ok: false, reason: "FUNDING_RATE_UNAVAILABLE" };
    }

    // Negative funding is adverse to a short. Reserve one full funding interval conservatively.
    const adverseFundingPerContract = Math.max(0, -fundingRate) * qualifiedEntry * contractValue;
    const sized = sizePosition({
      equity: walletEquity,
      available: availableBalance,
      entryPrice: qualifiedEntry,
      stopLoss,
      leverage: Math.min(config.DEFAULT_LEVERAGE, product.max_leverage ?? config.MAX_LEVERAGE),
      marginFraction: config.MAX_MARGIN_FRACTION,
      riskFraction: config.MAX_RISK_PER_TRADE_FRACTION,
      contractValue,
      minSize,
      quantityPrecision,
      feeRate: config.ESTIMATED_TAKER_FEE_RATE,
      slippageRate: config.ESTIMATED_SLIPPAGE_RATE,
      extraCostPerContract: adverseFundingPerContract,
    });
    if (!sized.ok) {
      logger.warn({ symbol, reason: sized.reason, contractValue, riskBudget: walletEquity * config.MAX_RISK_PER_TRADE_FRACTION }, "Plan rejected by risk-based sizing");
      return { ok: false, reason: sized.reason || "RISK_SIZING_REJECTED" };
    }

    const grossReward = (qualifiedEntry - takeProfit) * sized.quantity * contractValue;
    const entryFee = qualifiedEntry * sized.quantity * contractValue * config.ESTIMATED_TAKER_FEE_RATE;
    const exitFee = takeProfit * sized.quantity * contractValue * config.ESTIMATED_TAKER_FEE_RATE;
    const slippage = (qualifiedEntry + takeProfit) * sized.quantity * contractValue * config.ESTIMATED_SLIPPAGE_RATE;
    const adverseFunding = adverseFundingPerContract * sized.quantity;
    const estimatedNetProfit = grossReward - entryFee - exitFee - slippage - adverseFunding;
    const minimumNetProfit = sized.actualNotional * config.SCALP_MIN_NET_PROFIT_PCT;
    if (!Number.isFinite(estimatedNetProfit) || estimatedNetProfit < minimumNetProfit) {
      return { ok: false, reason: "NET_EXPECTANCY_BELOW_MINIMUM" };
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
        estimatedRisk: sized.estimatedRisk,
        clientOrderId: `sl-${crypto.randomUUID().slice(0, 12)}`,
        setup: scalp.telemetry as unknown as SetupTelemetry,
      },
    };
  }
}
