import { describe, it, expect } from "vitest";
import { attributeBotOrders, groupBotOrders, summarize, isBotClientOrderId } from "../src/history/orders.js";

const bot = [
  { id: 1, client_order_id: "sl-abc", product_symbol: "STRKUSD", side: "sell", order_type: "market_order", size: 10, filled_size: 10, average_fill_price: "1.2", state: "closed", created_at: 1_700_000_000_000_000, paid_commission: "0.01" },
  { id: 2, client_order_id: "sl-abc-sl", product_symbol: "STRKUSD", side: "buy", stop_order_type: "stop_loss_order", stop_price: "1.3", size: 10, unfilled_size: 10, state: "cancelled", created_at: 1_700_000_100_000_000 },
  { id: 3, client_order_id: "sl-abc-tp", product_symbol: "STRKUSD", side: "buy", stop_order_type: "take_profit_order", stop_price: "1.0", size: 10, filled_size: 10, average_fill_price: "1.0", state: "closed", created_at: 1_700_000_200_000_000, paid_commission: "0.01" },
];

describe("bot order attribution", () => {
  it("includes only bot-originated orders", () => {
    const result = attributeBotOrders([...bot, { id: 9, client_order_id: "manual-1", product_symbol: "BTCUSD", side: "buy", state: "closed" }]);
    expect(result.map((o) => o.exchangeOrderId)).toEqual(["1", "2", "3"]);
    expect(result.every((o) => o.source === "SHORTLINE BOT")).toBe(true);
  });

  it("excludes manual and unknown-origin orders", () => {
    expect(attributeBotOrders([{ id: 1 }, { id: 2, client_order_id: null }, { id: 3, client_order_id: "user-order" }])).toEqual([]);
    expect(isBotClientOrderId("sl-")).toBe(false);
  });

  it("represents partial fills and groups one position", () => {
    const partial = attributeBotOrders([{ id: 4, client_order_id: "sl-part", product_symbol: "REDUSD", side: "sell", size: 10, filled_size: 4, unfilled_size: 6, state: "open" }]);
    expect(partial[0].status).toBe("PARTIALLY FILLED");
    expect(partial[0].remainingQuantity).toBe(6);
    const groups = groupBotOrders(attributeBotOrders(bot));
    expect(groups).toHaveLength(1);
    expect(groups[0].orders).toHaveLength(3);
    expect(groups[0].realizedPnl).toBeCloseTo(2);
  });

  it("does not double-count position P&L and handles missing fields", () => {
    const groups = groupBotOrders(attributeBotOrders(bot));
    const summary = summarize(groups);
    expect(summary.completedPositions).toBe(1);
    expect(summary.totalRealizedPnl).toBeCloseTo(2);
    expect(summary.totalFees).toBeCloseTo(0.02);
    const missing = attributeBotOrders([{ id: 5, client_order_id: "sl-missing", product_symbol: null, side: null, state: null }]);
    expect(missing[0].symbol).toBe("N/A");
    expect(missing[0].executionPrice).toBeNull();
  });
});
