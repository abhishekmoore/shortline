import { liveOrdersEnabled } from "./config.js";
import { submitOwnedOrder, classifyOrder, filledQuantity, ExchangeOrder } from "./exchange.js";

export function sizeOrder(product: any, maxMarginUsd: number, leverage: number, price: number) {
  const min = Number(product?.minimum_order_size);
  const contractValue = Number(product?.contract_value);
  const tick = Number(product?.tick_size);
  if (!product || product.state !== "live") return { ok: false, reason: "CONTRACT_NOT_ACTIVE" };
  if (!Number.isFinite(min) || min <= 0) return { ok: false, reason: "MIN_SIZE_INVALID" };
  if (!Number.isFinite(contractValue) || contractValue <= 0) return { ok: false, reason: "CONTRACT_VALUE_INVALID" };
  if (!Number.isFinite(tick) || tick <= 0) return { ok: false, reason: "TICK_SIZE_INVALID" };
  if (!Number.isFinite(price) || price <= 0) return { ok: false, reason: "PRICE_INVALID" };
  const quantity = Math.floor((maxMarginUsd * leverage) / (price * contractValue));
  if (!Number.isInteger(quantity) || quantity < min) return { ok: false, reason: "QUANTITY_BELOW_MINIMUM" };
  return { ok: true, quantity };
}

export function isNextFinalizedCandle(signalTime: number, candles: any[], nowSec: number): boolean {
  return Array.isArray(candles) && candles.some((c) => Number(c.time) === signalTime + 60 && Number(c.time) + 60 <= nowSec);
}

export async function submitEntry(client: { placeOrder?: (b: Record<string, unknown>) => Promise<any> }, cycleId: string, symbol: string, side: "buy" | "sell", quantity: number) {
  return submitOwnedOrder(client, { client_order_id: cycleId, symbol, side, size: quantity, order_type: "market_order" });
}

export function applyConfirmedFill(order: ExchangeOrder | null) {
  const kind = classifyOrder(order);
  if (kind === "UNKNOWN" || kind === "PENDING") return { ok: false, reason: kind, filled: 0 };
  if (kind === "REJECTED") return { ok: false, reason: "REJECTED", filled: 0 };
  return { ok: true, reason: kind, filled: filledQuantity(order || {}) };
}

export function hedgeVerifiedLegs(entryQty: number, positions: { symbol: string; side: string; size: number }[], symbol: string) {
  const legs = positions.filter((p) => p.symbol === symbol && p.size > 0);
  const long = legs.find((p) => p.side === "LONG");
  const short = legs.find((p) => p.side === "SHORT");
  return Boolean(long && short && long.size === entryQty && short.size === entryQty);
}

export function canWrite(): boolean {
  return liveOrdersEnabled();
}

export interface ExitLeg { symbol: string; side: "LONG" | "SHORT"; remaining: number; }

export function confirmedLegs(symbol: string, positions: any[]): ExitLeg[] {
  return (Array.isArray(positions) ? positions : [])
    .filter((p) => p.symbol === symbol && Number.isFinite(Number(p.size ?? p.quantity)) && Number(p.size ?? p.quantity) > 0)
    .map((p) => ({ symbol, side: String(p.side).toUpperCase() as "LONG" | "SHORT", remaining: Number(p.size ?? p.quantity) }));
}

export function exitClientId(cycleId: string, side: string) {
  return `${cycleId}-exit-${side.toLowerCase()}`;
}

export function existingExit(orders: any[], clientId: string) {
  return (Array.isArray(orders) ? orders : []).find((o) => o.client_order_id === clientId);
}

export async function submitExitLeg(client: { placeOrder?: (b: Record<string, unknown>) => Promise<any> }, cycleId: string, leg: ExitLeg) {
  const clientOrderId = exitClientId(cycleId, leg.side);
  return { clientOrderId, ...(await submitOwnedOrder(client, { client_order_id: clientOrderId, symbol: leg.symbol, side: leg.side === "LONG" ? "sell" : "buy", size: leg.remaining, reduce_only: true, order_type: "market_order" })) };
}

export function exposureFlat(symbol: string, positions: any[]): boolean {
  return confirmedLegs(symbol, positions).length === 0;
}
