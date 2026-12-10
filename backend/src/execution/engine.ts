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
}

export class ExecutionEngine {
  constructor(
    private client: DeltaClient,
    private positions: PositionManager
  ) {}

  async executeShort(plan: TradePlan): Promise<ExecutionResult> {
    const correlationId = crypto.randomUUID();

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

      const filledQty = parseFloat(entryOrder?.filled_size || entryOrder?.size || "0");
      const state = entryOrder?.state;
      const isFilled = state === "closed" || filledQty > 0;

      if (!isFilled || filledQty <= 0) {
        return { success: false, error: "ENTRY_NOT_FILLED", filledQuantity: 0 };
      }

      const fillPrice = parseFloat(entryOrder.average_fill_price || plan.entryPrice);
      const partial = filledQty < plan.quantity;

      await this.client.placeOrder({
        product_id: plan.productId,
        size: filledQty,
        side: "buy",
        order_type: "market_order",
        reduce_only: "true",
        stop_order_type: "stop_loss_order",
        stop_price: plan.stopLoss.toString(),
        client_order_id: `${plan.clientOrderId}-sl`,
      });

      await this.client.placeOrder({
        product_id: plan.productId,
        size: filledQty,
        side: "buy",
        order_type: "limit_order",
        limit_price: plan.takeProfit.toString(),
        reduce_only: "true",
        stop_order_type: "take_profit_order",
        stop_price: plan.takeProfit.toString(),
        client_order_id: `${plan.clientOrderId}-tp`,
      });

      const protection = await this.positions.verifyProtectiveOrders(plan.productId, filledQty);
      if (!protection.slPresent || !protection.tpPresent) {
        logEvent({
          eventId: crypto.randomUUID(),
          severity: "critical",
          component: "execution",
          message: "Protective orders not confirmed for filled quantity",
          symbol: plan.symbol,
          correlationId,
          data: { ...protection, filledQty },
        });
        return { success: false, error: "PROTECTIVE_ORDERS_NOT_CONFIRMED", fillPrice, filledQuantity: filledQty, partial };
      }

      logEvent({
        eventId: crypto.randomUUID(),
        severity: "info",
        component: "execution",
        message: "SHORT position opened and protected",
        symbol: plan.symbol,
        correlationId,
        data: { fillPrice, filledQuantity: filledQty, partial },
      });

      return {
        success: true,
        orderId: entryOrder.id,
        fillPrice,
        filledQuantity: filledQty,
        protected: true,
        partial,
      };
    } catch (err: any) {
      const status = err instanceof DeltaApiError ? err.status : undefined;
      const code = err instanceof DeltaApiError ? err.code : null;
      const message = err instanceof DeltaApiError ? err.deltaMessage : err?.message;
      logger.error({ symbol: plan.symbol, status, code, message }, "Execution failed");
      return { success: false, error: code || message || "EXECUTION_FAILED", status, code, message };
    }
  }
}
