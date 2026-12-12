export interface RawOrder {
  id?: number | string;
  client_order_id?: string | null;
  product_symbol?: string | null;
  side?: string | null;
  order_type?: string | null;
  stop_order_type?: string | null;
  size?: number | string | null;
  unfilled_size?: number | string | null;
  filled_size?: number | string | null;
  average_fill_price?: number | string | null;
  limit_price?: number | string | null;
  stop_price?: number | string | null;
  state?: string | null;
  created_at?: number | string | null;
  updated_at?: number | string | null;
  paid_commission?: number | string | null;
  commission?: number | string | null;
  meta_data?: { leverage?: number | string } | null;
}

export interface BotOrder {
  positionId: string;
  exchangeOrderId: string;
  symbol: string;
  side: string;
  orderType: string;
  role: "ENTRY" | "STOP_LOSS" | "TAKE_PROFIT" | "OTHER";
  timestamp: string | null;
  executionPrice: number | null;
  quantity: number | null;
  filledQuantity: number | null;
  remainingQuantity: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  fees: number | null;
  status: string;
  source: "SHORTLINE BOT";
  strategy: string | null;
}

const BOT_PREFIX = "sl-";

export function isBotClientOrderId(id: unknown): id is string {
  return typeof id === "string" && id.startsWith(BOT_PREFIX) && id.length > BOT_PREFIX.length;
}

export function positionIdFromClientOrder(id: string): string {
  return id.replace(/-(sl|tp)$/, "");
}

export function roleFromClientOrder(id: string, stopType?: string | null): BotOrder["role"] {
  if (id.endsWith("-sl") || stopType === "stop_loss_order") return "STOP_LOSS";
  if (id.endsWith("-tp") || stopType === "take_profit_order") return "TAKE_PROFIT";
  return "ENTRY";
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function toTimestamp(value: unknown): string | null {
  const n = num(value);
  if (n === null) return typeof value === "string" && value ? value : null;
  const ms = n > 1e14 ? n / 1000 : n > 1e11 ? n : n * 1000;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function statusLabel(state: unknown, filled: number | null, size: number | null): string {
  const s = String(state || "").toLowerCase();
  if (s === "cancelled" || s === "canceled") return "CANCELLED";
  if (s === "rejected") return "REJECTED";
  if (filled !== null && size !== null && filled > 0 && filled < size) return "PARTIALLY FILLED";
  if (s === "closed" || (filled !== null && size !== null && filled >= size && size > 0)) return "FILLED";
  if (s === "open" || s === "pending") return "SUBMITTED";
  return s ? s.toUpperCase() : "N/A";
}

export function attributeBotOrders(raw: unknown[]): BotOrder[] {
  if (!Array.isArray(raw)) return [];
  const out: BotOrder[] = [];
  for (const item of raw) {
    const order = item as RawOrder;
    if (!isBotClientOrderId(order?.client_order_id)) continue;
    if (order.id === undefined || order.id === null || order.id === "") continue;
    const size = num(order.size);
    const unfilled = num(order.unfilled_size);
    const filled = num(order.filled_size) ?? (size !== null && unfilled !== null ? Math.max(0, size - unfilled) : null);
    out.push({
      positionId: positionIdFromClientOrder(order.client_order_id),
      exchangeOrderId: String(order.id),
      symbol: order.product_symbol || "N/A",
      side: (order.side || "N/A").toUpperCase(),
      orderType: (order.stop_order_type || order.order_type || "N/A").toUpperCase(),
      role: roleFromClientOrder(order.client_order_id, order.stop_order_type),
      timestamp: toTimestamp(order.created_at || order.updated_at),
      executionPrice: num(order.average_fill_price),
      quantity: size,
      filledQuantity: filled,
      remainingQuantity: unfilled,
      stopLoss: order.stop_order_type === "stop_loss_order" ? num(order.stop_price) : null,
      takeProfit: order.stop_order_type === "take_profit_order" ? num(order.stop_price) : null,
      fees: num(order.paid_commission) ?? num(order.commission),
      status: statusLabel(order.state, filled, size),
      source: "SHORTLINE BOT",
      strategy: null,
    });
  }
  return out;
}

export function groupBotOrders(orders: BotOrder[]) {
  const groups = new Map<string, BotOrder[]>();
  for (const order of orders) {
    const list = groups.get(order.positionId) || [];
    list.push(order);
    groups.set(order.positionId, list);
  }
  return [...groups.entries()].map(([positionId, legs]) => {
    const entry = legs.find((o) => o.role === "ENTRY");
    const exit = legs.find((o) => o.role !== "ENTRY" && o.status === "FILLED");
    const realized = entry && exit && entry.executionPrice && exit.executionPrice && entry.filledQuantity
      ? Number(((entry.executionPrice - exit.executionPrice) * entry.filledQuantity).toFixed(8))
      : null;
    return {
      positionId,
      symbol: entry?.symbol || legs[0]?.symbol || "N/A",
      entryPrice: entry?.executionPrice ?? null,
      exitPrice: exit?.executionPrice ?? null,
      stopLoss: legs.find((o) => o.role === "STOP_LOSS")?.stopLoss ?? null,
      takeProfit: legs.find((o) => o.role === "TAKE_PROFIT")?.takeProfit ?? null,
      realizedPnl: realized,
      fees: Number(legs.reduce((sum, o) => sum + (o.fees || 0), 0).toFixed(8)),
      status: exit ? "COMPLETED" : entry?.status || "OPEN",
      orders: legs,
    };
  });
}

export function summarize(groups: ReturnType<typeof groupBotOrders>) {
  const completed = groups.filter((g) => g.status === "COMPLETED" && g.realizedPnl !== null);
  const wins = completed.filter((g) => (g.realizedPnl || 0) > 0);
  const losses = completed.filter((g) => (g.realizedPnl || 0) < 0);
  return {
    totalOrders: groups.reduce((sum, g) => sum + g.orders.length, 0),
    completedPositions: completed.length,
    winningPositions: wins.length,
    losingPositions: losses.length,
    totalRealizedPnl: Number(completed.reduce((sum, g) => sum + (g.realizedPnl || 0), 0).toFixed(8)),
    totalFees: Number(groups.reduce((sum, g) => sum + g.fees, 0).toFixed(8)),
    winRate: completed.length ? Number((wins.length / completed.length).toFixed(4)) : null,
  };
}
