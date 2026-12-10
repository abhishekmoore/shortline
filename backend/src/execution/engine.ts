import { DeltaClient, DeltaApiError } from "../delta/client.js";
import { TradePlan } from "./planner.js";
import { PositionManager } from "../position/manager.js";
import { logger, logEvent } from "../logger.js";
import crypto from "crypto";

export interface ExecutionResult {
  success: boolean;
  orderId?: string;
  fillPrice?: number;
  filledQuantity?: number;
  error?: string;
  status?: number;
  code?: string | null;
  message?: string | null;
  protected?: boolean;
  partial?: boolean;
  exposure?: boolean;
  unresolvedOrders?: boolean;
  stage?: "ENTRY_REJECTED" | "ENTRY_NOT_FILLED" | "PROTECTION_FAILED" | "PROTECTED";
}

export class ExecutionEngine {
  constructor(
    private client: DeltaClient,
    private positions: PositionManager
  ) {}

  async executeShort(plan: TradePlan): Promise<ExecutionResult> {
    const correlationId = crypto.randomUUID();
    let filledQty = 0;
    let fillPrice = plan.entryPrice;

    logEvent({
      eventId: crypto.randomUUID(),
      severity: "info",
      component: "execution",
      message: "Attempting SHORT entry",
      symbol: plan.symbol,
      correlationId,
      data: {
        productId: plan.productId,
        symbol: plan.symbol,
        side: "sell",
        quantity: plan.quantity,
        orderType: "market_order",
        marginMode: "ISOLATED",
        leverage: plan.leverage,
        stopLoss: plan.stopLoss,
        takeProfit: plan.takeProfit,
        clientOrderId: plan.clientOrderId,
      },
    });

    try {
      await this.client.setLeverage(plan.productId, plan.leverage);
      const entryOrder = await this.client.placeOrder({
        product_id: plan.productId,
        size: plan.quantity,
        side: "sell",
        order_type: "market_order",
        client_order_id: plan.clientOrderId,
        time_in_force: "ioc",
      });

      filledQty = parseFloat(entryOrder?.filled_size || "0");
      const state = entryOrder?.state;
      if (!(state === "closed" || filledQty > 0) || filledQty <= 0) {
        return { success: false, error: "ENTRY_NOT_FILLED", filledQuantity: 0, exposure: false, stage: "ENTRY_NOT_FILLED" };
      }

      fillPrice = parseFloat(entryOrder.average_fill_price || plan.entryPrice);
      const partial = filledQty < plan.quantity;
      const protectedSize = Math.floor(filledQty);
      if (protectedSize <= 0) {
        return this.handleProtectionFailure(plan, filledQty, fillPrice, partial, "INVALID_PROTECTION_SIZE", null, correlationId);
      }

      try {
        await this.client.placeOrder({
          product_id: plan.productId,
          size: protectedSize,
          side: "buy",
          order_type: "market_order",
          reduce_only: "true",
          stop_order_type: "stop_loss_order",
          stop_price: String(plan.stopLoss),
          stop_trigger_method: "mark_price",
          time_in_force: "gtc",
          client_order_id: `${plan.clientOrderId}-sl`,
        });
      } catch (err) {
        return this.handleProtectionFailure(plan, filledQty, fillPrice, partial, "STOP_LOSS_REJECTED", err, correlationId);
      }

      try {
        await this.client.placeOrder({
          product_id: plan.productId,
          size: protectedSize,
          side: "buy",
          order_type: "limit_order",
          limit_price: String(plan.takeProfit),
          reduce_only: "true",
          stop_order_type: "take_profit_order",
          stop_price: String(plan.takeProfit),
          stop_trigger_method: "mark_price",
          time_in_force: "gtc",
          client_order_id: `${plan.clientOrderId}-tp`,
        });
      } catch (err) {
        return this.handleProtectionFailure(plan, filledQty, fillPrice, partial, "TAKE_PROFIT_REJECTED", err, correlationId);
      }

      const protection = await this.positions.verifyProtectiveOrders(plan.productId, protectedSize);
      if (!protection.verified || !protection.slPresent || !protection.tpPresent) {
        return this.handleProtectionFailure(plan, filledQty, fillPrice, partial, "PROTECTION_UNVERIFIED", protection, correlationId);
      }

      return { success: true, orderId: entryOrder.id, fillPrice, filledQuantity: filledQty, protected: true, partial, exposure: true, stage: "PROTECTED" };
    } catch (err: any) {
      if (filledQty > 0) return this.handleProtectionFailure(plan, filledQty, fillPrice, filledQty < plan.quantity, "PROTECTION_FAILED", err, correlationId);
      const status = err instanceof DeltaApiError ? err.status : undefined;
      const code = err instanceof DeltaApiError ? err.code : null;
      const message = err instanceof DeltaApiError ? err.deltaMessage : err?.message;
      logger.error({ symbol: plan.symbol, status, code, message }, "Entry rejected");
      return { success: false, error: code || message || "EXECUTION_FAILED", status, code, message, exposure: false, stage: "ENTRY_REJECTED" };
    }
  }

  private async handleProtectionFailure(plan: TradePlan, filledQty: number, fillPrice: number, partial: boolean, reason: string, cause: unknown, correlationId: string): Promise<ExecutionResult> {
    this.positions.recordOpenExposure(plan.symbol, filledQty, fillPrice);
    logEvent({
      eventId: crypto.randomUUID(),
      severity: "critical",
      component: "execution",
      message: "Entry filled but protection failed — exposure recorded",
      symbol: plan.symbol,
      correlationId,
      data: { reason, filledQty, fillPrice, cause: cause instanceof Error ? cause.message : cause },
    });
    const close = await this.positions.emergencyClose(plan.symbol);
    if (!close.success || close.remaining !== 0) {
      return {
        success: false,
        error: reason,
        fillPrice,
        filledQuantity: filledQty,
        partial,
        exposure: true,
        unresolvedOrders: false,
        stage: "PROTECTION_FAILED",
        message: close.error || "Emergency close did not confirm flat — protective orders preserved",
      };
    }

    const cleanup = await this.positions.cancelResidualOrders(plan.productId);
    const leftover = cleanup.remaining !== 0 || !!cleanup.error;
    if (!leftover) {
      return { success: false, error: reason, fillPrice, filledQuantity: filledQty, partial, exposure: false, unresolvedOrders: false, stage: "PROTECTION_FAILED", message: "Emergency close confirmed flat and residual orders cleared" };
    }
    return {
      success: false,
      error: "UNRESOLVED_ORDERS",
      fillPrice,
      filledQuantity: filledQty,
      partial,
      exposure: true,
      unresolvedOrders: true,
      stage: "PROTECTION_FAILED",
      message: cleanup.error || "Residual protective orders remain after confirmed flat close",
    };
  }
}
