import { DeltaClient } from "../delta/client.js";
import { DatabaseManager } from "../db/schema.js";
import { logger, logEvent } from "../logger.js";
import { shouldExitOnMarginRoi, MARGIN_ROI_EXIT_PERCENT } from "./profitExit.js";
import crypto from "crypto";

function isReduceOnly(value: unknown): boolean {
  return value === true || value === "true" || value === 1 || value === "1";
}

function isActive(order: any): boolean {
  const state = String(order?.state || order?.status || "").toLowerCase();
  return state === "open" || state === "pending" || state === "untriggered";
}

function closesShort(order: any): boolean {
  return String(order?.side || "").toLowerCase() === "buy";
}

export function evaluateProtection(position: any, orders: any[]): { stopLoss: any; takeProfit: any; verified: boolean; status: string } {
  const productId = Number(position?.product_id);
  const size = Math.abs(parseFloat(position?.size || position?.quantity || "0"));
  if (!Number.isFinite(productId) || !Number.isFinite(size) || size <= 0) {
    return { stopLoss: null, takeProfit: null, verified: false, status: "UNVERIFIED" };
  }
  const related = orders.filter((o) => Number(o.product_id) === productId);
  const sl = related.find((o) => o.stop_order_type === "stop_loss_order" && isReduceOnly(o.reduce_only) && isActive(o) && closesShort(o));
  const tp = related.find((o) => o.stop_order_type === "take_profit_order" && isReduceOnly(o.reduce_only) && isActive(o) && closesShort(o));
  const slSize = sl ? Math.abs(parseFloat(sl.size || "0")) : 0;
  const tpSize = tp ? Math.abs(parseFloat(tp.size || "0")) : 0;
  const slCovers = !!sl && slSize >= size;
  const tpCovers = !!tp && tpSize >= size;
  return {
    stopLoss: sl ? { price: parseFloat(sl.stop_price || sl.limit_price || "") || null, status: sl.state || sl.status || "open", size: slSize, covers: slCovers } : null,
    takeProfit: tp ? { price: parseFloat(tp.stop_price || tp.limit_price || "") || null, status: tp.state || tp.status || "open", size: tpSize, covers: tpCovers } : null,
    verified: slCovers && tpCovers,
    status: slCovers && tpCovers ? "VERIFIED" : "UNVERIFIED",
  };
}

export function positionSize(position: any): number | null {
  return finiteNumber(position?.size ?? position?.quantity);
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || value.trim() === "") return null;
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function validatePositions(positions: unknown): { ok: true; open: number } | { ok: false; reason: string } {
  if (!Array.isArray(positions)) return { ok: false, reason: "INVALID_POSITIONS_RESPONSE" };
  let open = 0;
  for (const p of positions) {
    if (!p || typeof p !== "object") return { ok: false, reason: "INVALID_POSITION_OBJECT" };
    const size = finiteNumber((p as any).size ?? (p as any).quantity);
    if (size === null) return { ok: false, reason: "INVALID_POSITION_SIZE" };
    if (Math.abs(size) > 0) open += 1;
  }
  return { ok: true, open };
}

export function validateOrders(orders: unknown): { ok: true; count: number } | { ok: false; reason: string } {
  if (!Array.isArray(orders)) return { ok: false, reason: "INVALID_ORDERS_RESPONSE" };
  for (const order of orders) {
    if (!order || typeof order !== "object" || (order as any).id == null) return { ok: false, reason: "INVALID_ORDER_OBJECT" };
  }
  return { ok: true, count: orders.length };
}


function upsertOpenPosition(db: DatabaseManager["db"], symbol: string, quantity: number, entryPrice: number | null): void {
  const existing = db.prepare(`SELECT id FROM positions WHERE symbol = ? AND status = 'open'`).get(symbol);
  if (existing) {
    db.prepare(`UPDATE positions SET side = 'SHORT', quantity = ?, entry_price = ? WHERE symbol = ? AND status = 'open'`).run(quantity, entryPrice, symbol);
    return;
  }
  db.prepare(`INSERT INTO positions (symbol, side, quantity, entry_price, status) VALUES (?, 'SHORT', ?, ?, 'open')`).run(symbol, quantity, entryPrice);
}

function closeOpenPositions(db: DatabaseManager["db"], symbol?: string): void {
  const open = (symbol
    ? db.prepare(`SELECT symbol FROM positions WHERE symbol = ? AND status = 'open'`).all(symbol)
    : db.prepare(`SELECT symbol FROM positions WHERE status = 'open'`).all()) as { symbol: string }[] || [];
  for (const row of open) {
    db.prepare(`DELETE FROM positions WHERE symbol = ? AND status = 'closed'`).run(row.symbol);
  }
  if (symbol) {
    db.prepare(`UPDATE positions SET status = 'closed', closed_at = CURRENT_TIMESTAMP WHERE symbol = ? AND status = 'open'`).run(symbol);
  } else {
    db.prepare(`UPDATE positions SET status = 'closed', closed_at = CURRENT_TIMESTAMP WHERE status = 'open'`).run();
  }
}

export class PositionManager {
  constructor(private delta: DeltaClient, private db: DatabaseManager) {}

  recordOpenExposure(symbol: string, quantity: number, entryPrice: number): void {
    upsertOpenPosition(this.db.db, symbol, quantity, entryPrice);
  }

  async getOpenPositionCount(): Promise<number> {
    const positions = await this.delta.getPositions();
    const validated = validatePositions(positions);
    if (!validated.ok) throw new Error(validated.reason);
    return validated.open;
  }

  async getOpenOrderCount(): Promise<number> {
    const orders = await this.delta.getOpenOrders();
    const validated = validateOrders(orders);
    if (!validated.ok) throw new Error(validated.reason);
    return validated.count;
  }

  async reconcile(): Promise<{ openPositions: number; unresolvedOrders: number; flat: boolean }> {
    const correlationId = crypto.randomUUID();
    try {
      const positions = await this.delta.getPositions();
      const orders = await this.delta.getOpenOrders();
      const pos = validatePositions(positions);
      const ord = validateOrders(orders);
      if (!pos.ok || !ord.ok) {
        return { openPositions: -1, unresolvedOrders: -1, flat: false };
      }

      logEvent({
        eventId: crypto.randomUUID(),
        severity: "info",
        component: "position-manager",
        message: "Reconciliation",
        correlationId,
        data: { openPositions: pos.open, openOrders: ord.count },
      });

      const openRows: { symbol: string; size: number; entry: number | null }[] = [];
      for (const p of positions as any[]) {
        const size = finiteNumber(p.size ?? p.quantity);
        if (size === null) return { openPositions: -1, unresolvedOrders: -1, flat: false };
        if (Math.abs(size) === 0) continue;
        const symbol = p.product_symbol || p.symbol;
        if (!symbol) return { openPositions: -1, unresolvedOrders: -1, flat: false };
        openRows.push({ symbol, size: Math.abs(size), entry: finiteNumber(p.entry_price) });
      }
      for (const row of openRows) upsertOpenPosition(this.db.db, row.symbol, row.size, row.entry);

      const openSymbols = new Set(openRows.map((p) => p.symbol));
      if (!this.db.isPositionLockHeld()) {
        const dbOpen = this.db.db.prepare(`SELECT symbol FROM positions WHERE status = 'open'`).all() as { symbol: string }[];
        for (const row of dbOpen) {
          if (!openSymbols.has(row.symbol)) closeOpenPositions(this.db.db, row.symbol);
        }
      }

      return {
        openPositions: pos.open,
        unresolvedOrders: ord.count,
        flat: pos.open === 0 && ord.count === 0,
      };
    } catch (err) {
      logger.error(err, "Reconciliation failed");
      return { openPositions: -1, unresolvedOrders: -1, flat: false };
    }
  }

  async verifyProtectiveOrders(productId: number, expectedSize: number): Promise<{ slPresent: boolean; tpPresent: boolean; verified: boolean; slSize?: number; tpSize?: number; error?: string }> {
    try {
      const orders = await this.delta.getOpenOrders(productId);
      const result = evaluateProtection({ product_id: productId, size: expectedSize }, orders);
      return {
        verified: result.verified,
        slPresent: !!result.stopLoss,
        tpPresent: !!result.takeProfit,
        slSize: result.stopLoss?.size,
        tpSize: result.takeProfit?.size,
      };
    } catch (err: any) {
      return { verified: false, slPresent: false, tpPresent: false, error: err?.message || "PROTECTION_CHECK_FAILED" };
    }
  }

  async cancelResidualOrders(productId: number): Promise<{ cancelled: number; remaining: number; error?: string }> {
    try {
      const before = await this.delta.getOpenOrders(productId);
      const related = before.filter((o: any) => Number(o.product_id) === productId && (o.stop_order_type === "stop_loss_order" || o.stop_order_type === "take_profit_order"));
      for (const order of related) {
        if (order.id != null) await this.delta.cancelOrder(order.id);
      }
      const after = await this.delta.getOpenOrders(productId);
      const remaining = after.filter((o: any) => Number(o.product_id) === productId).length;
      return { cancelled: related.length, remaining };
    } catch (err: any) {
      return { cancelled: 0, remaining: -1, error: err?.message || "CANCEL_FAILED" };
    }
  }

  async emergencyClose(symbol: string): Promise<{ success: boolean; remaining: number; error?: string }> {
    logger.warn({ symbol }, "Emergency close initiated");
    try {
      const positions = await this.delta.getPositions();
      const pos = positions.find((p: any) => (p.product_symbol || p.symbol) === symbol);
      const rawSize = pos ? positionSize(pos) : 0;
      if (pos && rawSize === null) return { success: false, remaining: -1, error: "INVALID_POSITION_SIZE" };
      const size = Math.abs(rawSize ?? 0);
      if (size <= 0) {
        return { success: true, remaining: 0 };
      }

      const product = await this.delta.getProductBySymbol(symbol);
      if (!product) return { success: false, remaining: size, error: "PRODUCT_NOT_FOUND" };

      await this.delta.placeOrder({
        product_id: product.id,
        size,
        side: "buy",
        order_type: "market_order",
        reduce_only: "true",
        time_in_force: "ioc",
        client_order_id: `emg-${crypto.randomUUID().slice(0, 8)}`,
      });

      await new Promise((r) => setTimeout(r, 1500));
      const after = await this.delta.getPositions();
      const afterPos = after.find((p: any) => (p.product_symbol || p.symbol) === symbol);
      const rawRemaining = afterPos ? positionSize(afterPos) : 0;
      if (afterPos && rawRemaining === null) return { success: false, remaining: -1, error: "INVALID_POSITION_SIZE" };
      const remaining = Math.abs(rawRemaining ?? 0);

      if (remaining > 0) {
        return { success: false, remaining, error: "PARTIAL_OR_FAILED_CLOSE" };
      }

      closeOpenPositions(this.db.db, symbol);
      return { success: true, remaining: 0 };
    } catch (err: any) {
      logger.error(err, "Emergency close failed");
      return { success: false, remaining: -1, error: err.message || "EMERGENCY_CLOSE_FAILED" };
    }
  }


  async exitIfMaxHold(maxSec = 30 * 60): Promise<{ exited: boolean; symbol?: string; heldSec?: number; reason?: string }> {
    const positions = await this.delta.getPositions();
    const validated = validatePositions(positions);
    if (!validated.ok || validated.open === 0) return { exited: false };
    for (const position of positions as any[]) {
      const size = positionSize(position);
      if (size === null || size === 0) continue;
      const symbol = position.product_symbol || position.symbol;
      const opened = Date.parse(position.created_at || position.updated_at || "");
      if (!symbol || !Number.isFinite(opened)) return { exited: false, symbol, reason: "OPEN_TIME_UNKNOWN" };
      const heldSec = Math.floor((Date.now() - opened) / 1000);
      if (heldSec < maxSec) continue;
      const close = await this.emergencyClose(symbol);
      if (!close.success || close.remaining !== 0) {
        return { exited: false, symbol, heldSec, reason: close.error || "CLOSE_NOT_CONFIRMED" };
      }
      const productId = Number(position.product_id);
      if (Number.isFinite(productId)) {
        const cleanup = await this.cancelResidualOrders(productId);
        if (cleanup.remaining !== 0) logger.warn({ symbol, cleanup }, "Residual protective orders remain after max-hold exit");
      }
      return { exited: true, symbol, heldSec };
    }
    return { exited: false };
  }

  async exitIfMarginRoi(threshold = MARGIN_ROI_EXIT_PERCENT): Promise<{ exited: boolean; symbol?: string; roi?: number; reason?: string }> {
    const positions = await this.delta.getPositions();
    const validated = validatePositions(positions);
    if (!validated.ok || validated.open === 0) return { exited: false };
    for (const position of positions as any[]) {
      const size = positionSize(position);
      if (size === null || size === 0) continue;
      const decision = shouldExitOnMarginRoi(position, threshold);
      if (!decision.exit || decision.roi === null) continue;
      const symbol = position.product_symbol || position.symbol;
      if (!symbol) return { exited: false, roi: decision.roi, reason: "MISSING_SYMBOL" };
      logger.info({ symbol, roi: decision.roi, threshold }, "Margin ROI exit threshold reached");
      const close = await this.emergencyClose(symbol);
      if (!close.success || close.remaining !== 0) {
        return { exited: false, symbol, roi: decision.roi, reason: close.error || "CLOSE_NOT_CONFIRMED" };
      }
      const productId = Number(position.product_id);
      if (Number.isFinite(productId)) {
        const cleanup = await this.cancelResidualOrders(productId);
        if (cleanup.remaining !== 0) {
          logger.warn({ symbol, cleanup }, "Residual protective orders remain after margin ROI exit");
        }
      }
      return { exited: true, symbol, roi: decision.roi };
    }
    return { exited: false };
  }

  async ensureProtection(position: any): Promise<{ ok: boolean; error?: string; stopLoss?: number; takeProfit?: number }> {
    const symbol = position.product_symbol || position.symbol;
    const productId = Number(position.product_id);
    const size = positionSize(position);
    const entry = finiteNumber(position.entry_price) ?? finiteNumber(position.mark_price);
    if (!symbol || !Number.isFinite(productId) || size === null || Math.abs(size) <= 0 || entry === null || entry <= 0) {
      return { ok: false, error: "invalid position data for protection" };
    }
    const existing = await this.verifyProtectiveOrders(productId, Math.abs(size));
    if (existing.verified && existing.slPresent && existing.tpPresent) return { ok: true };

    const product = await this.delta.getProductBySymbol(symbol);
    const tick = parseFloat(product?.tick_size || "0.0001");
    const safeTick = Number.isFinite(tick) && tick > 0 ? tick : 0.0001;
    const snap = (price: number, direction: "up" | "down") => {
      const steps = direction === "up" ? Math.ceil(price / safeTick - 1e-12) : Math.floor(price / safeTick + 1e-12);
      const decimals = Math.min(12, (safeTick.toString().split(".")[1] || "").length);
      return Number((steps * safeTick).toFixed(decimals));
    };
    const mark = finiteNumber(position.mark_price) ?? entry;
    const risk = Math.max(entry * 0.02, safeTick * 5);
    let stopLoss = snap(Math.max(entry, mark) + risk, "up");
    let takeProfit = snap(Math.min(entry, mark) - risk * 2, "down");
    if (!(stopLoss > mark) || !(takeProfit > 0 && takeProfit < mark)) {
      return { ok: false, error: "calculated protective prices are invalid" };
    }
    const stopLimit = snap(stopLoss + safeTick * 3, "up");
    const takeLimit = snap(takeProfit + safeTick * 3, "up");
    try {
      await this.delta.placeBracketOrder({
        product_id: productId,
        product_symbol: symbol,
        stop_loss_price: String(stopLoss),
        stop_loss_limit_price: String(stopLimit),
        take_profit_price: String(takeProfit),
        take_profit_limit_price: String(takeLimit),
      });
      return { ok: true, stopLoss, takeProfit };
    } catch (err: any) {
      return { ok: false, error: err?.deltaMessage || err?.message || "bracket protection rejected", stopLoss, takeProfit };
    }
  }

  async reconcileLock(reason: string, executing = false): Promise<{ action: "released" | "held" | "blocked"; reason: string }> {
    const before = this.db.getPositionLock();
    if (!before.locked) return { action: "released", reason: "lock_not_held" };
    if (executing) return { action: "blocked", reason: "EXECUTION_IN_PROGRESS" };
    try {
      const positions = await this.delta.getPositions();
      const orders = await this.delta.getOpenOrders();
      const pos = validatePositions(positions);
      if (!pos.ok) return { action: "blocked", reason: pos.reason };
      const ord = validateOrders(orders);
      if (!ord.ok) return { action: "blocked", reason: ord.reason };
      if (pos.open > 0 || ord.count > 0) return { action: "held", reason: pos.open > 0 ? "exchange_position_open" : "exchange_order_open" };
      const released = this.db.db.transaction(() => {
        const ok = this.db.releaseIfGeneration(before.generation, reason);
        if (!ok) return false;
        closeOpenPositions(this.db.db);
        return true;
      })();
      return released ? { action: "released", reason } : { action: "held", reason: "lock_ownership_changed" };
    } catch (err: any) {
      return { action: "blocked", reason: err?.message || "EXCHANGE_UNAVAILABLE" };
    }
  }

  hasUnresolvedExposure(): boolean {
    try {
      const open = this.db.db.prepare(`SELECT COUNT(*) as c FROM positions WHERE status = 'open'`).get() as { c: number };
      return open.c > 0;
    } catch {
      return true;
    }
  }
}
