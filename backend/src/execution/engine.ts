import { DeltaClient } from "../delta/client.js";
import { TradePlan } from "./planner.js";
import { PositionManager } from "../position/manager.js";
import { logger, logEvent } from "../logger.js";
import crypto from "crypto";

export class ExecutionEngine {
  constructor(
    private client: DeltaClient,
    private positions: PositionManager
  ) {}

  async executeShort(plan: TradePlan): Promise<{ success: boolean; orderId?: string; fillPrice?: number; error?: string; protected?: boolean }> {
    const correlationId = crypto.randomUUID();

    logEvent({
      eventId: crypto.randomUUID(),
      severity: "info",
      component: "execution",
      message: "Attempting SHORT entry",
      symbol: plan.symbol,
      correlationId,
      data: { quantity: plan.quantity, leverage: plan.leverage, clientOrderId: plan.clientOrderId },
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

      const filled = entryOrder?.state === "closed" || (entryOrder?.filled_size && parseFloat(entryOrder.filled_size) > 0);
      if (!filled) {
        return { success: false, error: "ENTRY_NOT_FILLED" };
      }

      const fillPrice = parseFloat(entryOrder.average_fill_price || plan.entryPrice);

      await this.client.placeOrder({
        product_id: plan.productId,
        size: plan.quantity,
        side: "buy",
        order_type: "market_order",
        reduce_only: "true",
        stop_order_type: "stop_loss_order",
        stop_price: plan.stopLoss.toString(),
        client_order_id: `${plan.clientOrderId}-sl`,
      });

      await this.client.placeOrder({
        product_id: plan.productId,
        size: plan.quantity,
        side: "buy",
        order_type: "limit_order",
        limit_price: plan.takeProfit.toString(),
        reduce_only: "true",
        stop_order_type: "take_profit_order",
        stop_price: plan.takeProfit.toString(),
        client_order_id: `${plan.clientOrderId}-tp`,
      });

      const protection = await this.positions.verifyProtectiveOrders(plan.productId, plan.quantity);
      if (!protection.slPresent || !protection.tpPresent) {
        logEvent({
          eventId: crypto.randomUUID(),
          severity: "critical",
          component: "execution",
          message: "Protective orders not confirmed",
          symbol: plan.symbol,
          correlationId,
          data: protection,
        });
        return { success: false, error: "PROTECTIVE_ORDERS_NOT_CONFIRMED", fillPrice };
      }

      logEvent({
        eventId: crypto.randomUUID(),
        severity: "info",
        component: "execution",
        message: "SHORT position opened and protected",
        symbol: plan.symbol,
        correlationId,
        data: { fillPrice, quantity: plan.quantity },
      });

      return { success: true, orderId: entryOrder.id, fillPrice, protected: true };
    } catch (err: any) {
      logger.error({ err, symbol: plan.symbol }, "Execution failed");
      return { success: false, error: err.message || "EXECUTION_FAILED" };
    }
  }
}
