import { liveOrdersEnabled } from "./config.js";

export interface ExchangeOrder {
  id?: string;
  client_order_id?: string;
  state?: string;
  size?: number;
  unfilled_size?: number;
  average_fill_price?: string;
  side?: string;
}

export function filledQuantity(order: ExchangeOrder): number {
  const size = Number(order.size || 0);
  const unfilled = Number(order.unfilled_size || 0);
  return Math.max(0, size - unfilled);
}

export async function submitOwnedOrder(client: { placeOrder?: (body: Record<string, unknown>) => Promise<any> }, body: Record<string, unknown>) {
  if (!liveOrdersEnabled()) return { submitted: false, reason: "LIVE_ORDERS_DISABLED" };
  if (!client.placeOrder) return { submitted: false, reason: "CLIENT_CANNOT_PLACE" };
  const order = await client.placeOrder(body);
  return { submitted: true, order };
}

export function classifyOrder(order: ExchangeOrder | null): "FILLED" | "PARTIAL" | "REJECTED" | "PENDING" | "UNKNOWN" {
  if (!order) return "UNKNOWN";
  const state = String(order.state || "").toLowerCase();
  if (["cancelled", "rejected"].includes(state)) return "REJECTED";
  const filled = filledQuantity(order);
  const size = Number(order.size || 0);
  if (filled > 0 && filled < size) return "PARTIAL";
  if (state === "closed" || (size > 0 && filled === size)) return "FILLED";
  if (state === "open" || state === "pending") return "PENDING";
  return "UNKNOWN";
}
