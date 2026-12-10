import { describe, it, expect } from "vitest";
import { snapToTick } from "../src/execution/planner.js";
import { evaluateProtection } from "../src/position/manager.js";

describe("protective price calculation", () => {
  it("snaps a short stop above the tick and take-profit below it", () => {
    expect(snapToTick(0.10234, 0.0001, "up")).toBe(0.1024);
    expect(snapToTick(0.09678, 0.0001, "down")).toBe(0.0967);
  });

  it("recognizes pending stop-loss and take-profit orders", () => {
    const result = evaluateProtection({ product_id: 1, size: "6" }, [
      { id: 1, product_id: 1, stop_order_type: "stop_loss_order", reduce_only: "true", state: "pending", side: "buy", size: "6", stop_price: "0.1024" },
      { id: 2, product_id: 1, stop_order_type: "take_profit_order", reduce_only: "true", state: "pending", side: "buy", size: "6", stop_price: "0.0967" },
    ]);
    expect(result.verified).toBe(true);
    expect(result.stopLoss?.covers).toBe(true);
    expect(result.takeProfit?.covers).toBe(true);
  });
});
