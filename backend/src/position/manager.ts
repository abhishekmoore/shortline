import { DeltaClient } from "../delta/client.js";
import { DatabaseManager } from "../db/schema.js";
import { logger, logEvent } from "../logger.js";
import crypto from "crypto";

export class PositionManager {
  constructor(private delta: DeltaClient, private db: DatabaseManager) {}

  async getOpenPositionCount(): Promise<number> {
    try {
      const positions = await this.delta.getPositions();
      return positions.filter((p: any) => Math.abs(parseFloat(p.size || p.quantity || "0")) > 0).length;
    } catch {
      return 0;
    }
  }

  async reconcile(): Promise<{ openPositions: number; unresolvedOrders: number; flat: boolean }> {
    const correlationId = crypto.randomUUID();
    try {
      const positions = await this.delta.getPositions();
      const openPositions = positions.filter((p: any) => Math.abs(parseFloat(p.size || "0")) > 0);
      const orders = await this.delta.getOpenOrders();

      logEvent({
        eventId: crypto.randomUUID(),
        severity: "info",
        component: "position-manager",
        message: "Startup reconciliation",
        correlationId,
        data: { openPositions: openPositions.length, openOrders: orders.length },
      });

      for (const p of openPositions) {
        this.db.db.prepare(`
          INSERT OR REPLACE INTO positions (symbol, side, quantity, entry_price, status)
          VALUES (?, 'SHORT', ?, ?, 'open')
        `).run(p.product_symbol || p.symbol, Math.abs(parseFloat(p.size || "0")), parseFloat(p.entry_price || "0"));
      }

      return {
        openPositions: openPositions.length,
        unresolvedOrders: orders.length,
        flat: openPositions.length === 0,
      };
    } catch (err) {
      logger.error(err, "Reconciliation failed");
      return { openPositions: -1, unresolvedOrders: -1, flat: false };
    }
  }

  async verifyProtectiveOrders(productId: number, expectedSize: number): Promise<{ slPresent: boolean; tpPresent: boolean }> {
    try {
      const orders = await this.delta.getOpenOrders(productId);
      const sl = orders.some((o: any) => o.stop_order_type === "stop_loss_order" && o.reduce_only === "true");
      const tp = orders.some((o: any) => o.stop_order_type === "take_profit_order" && o.reduce_only === "true");
      return { slPresent: sl, tpPresent: tp };
    } catch {
      return { slPresent: false, tpPresent: false };
    }
  }

  async emergencyClose(symbol: string): Promise<boolean> {
    logger.warn({ symbol }, "Emergency close initiated");
    return false;
  }
}
