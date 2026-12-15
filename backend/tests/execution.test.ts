import { describe, it, expect, vi } from "vitest";
import { ExecutionEngine } from "../src/execution/engine.js";
import { PositionManager } from "../src/position/manager.js";
import { DeltaApiError } from "../src/delta/client.js";

describe("ExecutionEngine partial fills and protection", () => {
  it("sizes protective orders to actual filled quantity", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn()
        .mockResolvedValueOnce({ id: "entry-1", state: "closed", filled_size: "0.5", average_fill_price: "100", size: "1" })
        .mockResolvedValueOnce({ id: "sl-1" })
        .mockResolvedValueOnce({ id: "tp-1" }),
    };
    const mockPositions = {
      verifyProtectiveOrders: vi.fn().mockResolvedValue({ slPresent: true, tpPresent: true, verified: true }),
      recordOpenExposure: vi.fn(),
      emergencyClose: vi.fn(),
      cancelResidualOrders: vi.fn().mockResolvedValue({ cancelled: 0, remaining: 0 }),
    };

    const engine = new ExecutionEngine(mockClient as any, mockPositions as any);
    const plan = {
      symbol: "SOLUSD",
      productId: 123,
      side: "SHORT" as const,
      entryPrice: 100,
      stopLoss: 105,
      takeProfit: 95,
      quantity: 1,
      leverage: 3,
      allocatedMargin: 20,
      notional: 60,
      estimatedRisk: 5,
      clientOrderId: "test-oid",
    };

    const result = await engine.executeShort(plan);
    expect(result.success).toBe(true);
    expect(result.partial).toBe(true);
    expect(result.filledQuantity).toBe(0.5);
    expect(mockClient.placeOrder).toHaveBeenCalledTimes(3);
    expect(mockClient.placeOrder.mock.calls[1][0].size).toBe(0.5);
    expect(mockClient.placeOrder.mock.calls[2][0].size).toBe(0.5);
  });

  it("returns failure when protective orders not confirmed", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn().mockResolvedValue({ id: "e", state: "closed", filled_size: "1", average_fill_price: "100" }),
    };
    const mockPositions = {
      verifyProtectiveOrders: vi.fn().mockResolvedValue({ slPresent: false, tpPresent: true, verified: false }),
      recordOpenExposure: vi.fn(),
      emergencyClose: vi.fn().mockResolvedValue({ success: false, remaining: 1, error: "EMERGENCY_CLOSE_REJECTED" }),
      cancelResidualOrders: vi.fn().mockResolvedValue({ cancelled: 0, remaining: 1 }),
    };
    const engine = new ExecutionEngine(mockClient as any, mockPositions as any);
    const plan = { symbol: "SOLUSD", productId: 1, side: "SHORT" as const, entryPrice: 100, stopLoss: 105, takeProfit: 95, quantity: 1, leverage: 3, allocatedMargin: 10, notional: 30, estimatedRisk: 5, clientOrderId: "x" };
    const result = await engine.executeShort(plan);
    expect(result.success).toBe(false);
    expect(result.stage).toBe("PROTECTION_FAILED");
    expect(result.error).toBe("PROTECTION_UNVERIFIED");
    expect(result.exposure).toBe(true);
    expect(mockPositions.cancelResidualOrders).not.toHaveBeenCalled();
    expect(mockPositions.recordOpenExposure).toHaveBeenCalledWith("SOLUSD", 1, 100);
  });
});

describe("protection failure handling", () => {
  const plan = { symbol: "SOLUSD", productId: 1, side: "SHORT" as const, entryPrice: 100, stopLoss: 105, takeProfit: 95, quantity: 1, leverage: 3, allocatedMargin: 10, notional: 30, estimatedRisk: 5, clientOrderId: "x" };

  function positions(close: any) {
    return {
      verifyProtectiveOrders: vi.fn(),
      recordOpenExposure: vi.fn(),
      emergencyClose: vi.fn().mockResolvedValue(close),
      cancelResidualOrders: vi.fn().mockResolvedValue({ cancelled: 0, remaining: 0 }),
    };
  }

  it("treats an entry rejection as no exposure", async () => {
    const err = new DeltaApiError(400, { success: false, error: "InsufficientMargin", message: "not enough margin" });
    const mockClient = { setLeverage: vi.fn().mockResolvedValue({}), placeOrder: vi.fn().mockRejectedValue(err) };
    const mockPositions = positions({ success: true, remaining: 0 });
    const result = await new ExecutionEngine(mockClient as any, mockPositions as any).executeShort(plan);
    expect(result.stage).toBe("ENTRY_REJECTED");
    expect(result.exposure).toBe(false);
    expect(mockPositions.recordOpenExposure).not.toHaveBeenCalled();
  });

  it("does not cancel protective orders when emergency close is rejected", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn()
        .mockResolvedValueOnce({ id: "e", state: "closed", filled_size: "1", average_fill_price: "100" })
        .mockRejectedValueOnce(new Error("sl failed")),
    };
    const mockPositions = positions({ success: false, remaining: 1, error: "EMERGENCY_CLOSE_REJECTED" });
    const result = await new ExecutionEngine(mockClient as any, mockPositions as any).executeShort(plan);
    expect(mockPositions.cancelResidualOrders).not.toHaveBeenCalled();
    expect(result.exposure).toBe(true);
    expect(result.error).toBe("STOP_LOSS_REJECTED");
  });

  it("does not cancel protective orders on a partial emergency close", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn()
        .mockResolvedValueOnce({ id: "e", state: "closed", filled_size: "1", average_fill_price: "100" })
        .mockRejectedValueOnce(new Error("sl failed")),
    };
    const mockPositions = positions({ success: false, remaining: 0.4, error: "PARTIAL_OR_FAILED_CLOSE" });
    const result = await new ExecutionEngine(mockClient as any, mockPositions as any).executeShort(plan);
    expect(mockPositions.cancelResidualOrders).not.toHaveBeenCalled();
    expect(result.exposure).toBe(true);
  });

  it("records exposure and keeps it when stop-loss is rejected and emergency close fails", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn()
        .mockResolvedValueOnce({ id: "e", state: "closed", filled_size: "1", average_fill_price: "100" })
        .mockRejectedValueOnce(new DeltaApiError(400, { error: "InvalidProduct" })),
    };
    const mockPositions = positions({ success: false, remaining: 1, error: "EMERGENCY_CLOSE_REJECTED" });
    const result = await new ExecutionEngine(mockClient as any, mockPositions as any).executeShort(plan);
    expect(result.error).toBe("STOP_LOSS_REJECTED");
    expect(result.exposure).toBe(true);
    expect(result.stage).toBe("PROTECTION_FAILED");
    expect(mockPositions.recordOpenExposure).toHaveBeenCalled();
  });

  it("records exposure when take-profit is rejected", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn()
        .mockResolvedValueOnce({ id: "e", state: "closed", filled_size: "1", average_fill_price: "100" })
        .mockResolvedValueOnce({ id: "sl" })
        .mockRejectedValueOnce(new DeltaApiError(400, { error: "InvalidProduct" })),
    };
    const mockPositions = positions({ success: false, remaining: 1, error: "EMERGENCY_CLOSE_REJECTED" });
    const result = await new ExecutionEngine(mockClient as any, mockPositions as any).executeShort(plan);
    expect(result.error).toBe("TAKE_PROFIT_REJECTED");
    expect(result.exposure).toBe(true);
    expect(mockClient.placeOrder.mock.calls[1][0].size).toBe(1);
  });

  it("clears exposure only when emergency close confirms flat", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn()
        .mockResolvedValueOnce({ id: "e", state: "closed", filled_size: "0.5", average_fill_price: "100" })
        .mockRejectedValueOnce(new Error("sl failed")),
    };
    const mockPositions = positions({ success: true, remaining: 0 });
    const result = await new ExecutionEngine(mockClient as any, mockPositions as any).executeShort(plan);
    expect(result.partial).toBe(true);
    expect(result.filledQuantity).toBe(0.5);
    expect(result.exposure).toBe(false);
    expect(result.message).toBe("Emergency close confirmed flat and residual orders cleared");
  });

  it("cancels a leftover stop-loss after emergency close and does not report flat if it remains", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn()
        .mockResolvedValueOnce({ id: "e", state: "closed", filled_size: "1", average_fill_price: "100" })
        .mockResolvedValueOnce({ id: "sl" })
        .mockRejectedValueOnce(new Error("tp failed")),
    };
    const mockPositions = {
      verifyProtectiveOrders: vi.fn(),
      recordOpenExposure: vi.fn(),
      emergencyClose: vi.fn().mockResolvedValue({ success: true, remaining: 0 }),
      cancelResidualOrders: vi.fn().mockResolvedValue({ cancelled: 1, remaining: 1, error: "CANCEL_FAILED" }),
    };
    const result = await new ExecutionEngine(mockClient as any, mockPositions as any).executeShort(plan);
    expect(mockPositions.cancelResidualOrders).toHaveBeenCalledWith(1);
    expect(result.unresolvedOrders).toBe(true);
    expect(result.exposure).toBe(true);
    expect(result.error).toBe("UNRESOLVED_ORDERS");
  });

  it("reports flat only after leftover protective orders are confirmed gone", async () => {
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn()
        .mockResolvedValueOnce({ id: "e", state: "closed", filled_size: "1", average_fill_price: "100" })
        .mockResolvedValueOnce({ id: "sl" })
        .mockRejectedValueOnce(new Error("tp failed")),
    };
    const mockPositions = {
      verifyProtectiveOrders: vi.fn(),
      recordOpenExposure: vi.fn(),
      emergencyClose: vi.fn().mockResolvedValue({ success: true, remaining: 0 }),
      cancelResidualOrders: vi.fn().mockResolvedValue({ cancelled: 1, remaining: 0 }),
    };
    const result = await new ExecutionEngine(mockClient as any, mockPositions as any).executeShort(plan);
    expect(result.exposure).toBe(false);
    expect(result.unresolvedOrders).toBe(false);
  });
});

describe("exchange rejection", () => {
  const plan = { symbol: "AIOTUSD", productId: 44, side: "SHORT" as const, entryPrice: 1, stopLoss: 1.1, takeProfit: 0.9, quantity: 2, leverage: 3, allocatedMargin: 5, notional: 15, estimatedRisk: 1, clientOrderId: "rej" };

  it("returns the Delta status, code and message and does not retry", async () => {
    const err = new DeltaApiError(400, { success: false, error: "InsufficientMargin", message: "not enough margin" });
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn().mockRejectedValue(err),
    };
    const engine = new ExecutionEngine(mockClient as any, { verifyProtectiveOrders: vi.fn() } as any);
    const result = await engine.executeShort(plan);
    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(result.code).toBe("InsufficientMargin");
    expect(result.message).toBe("not enough margin");
    expect(mockClient.placeOrder).toHaveBeenCalledTimes(1);
  });

  it("handles a malformed rejection body without treating it as a fill", async () => {
    const err = new DeltaApiError(500, { unexpected: true });
    const mockClient = {
      setLeverage: vi.fn().mockResolvedValue({}),
      placeOrder: vi.fn().mockRejectedValue(err),
    };
    const engine = new ExecutionEngine(mockClient as any, {} as any);
    const result = await engine.executeShort(plan);
    expect(result.success).toBe(false);
    expect(result.filledQuantity).toBeUndefined();
    expect(result.status).toBe(500);
  });
});

describe("residual protective orders", () => {
  it("cancels leftover stop-loss and confirms with a fresh open-orders query", async () => {
    const mockDelta = {
      getOpenOrders: vi.fn()
        .mockResolvedValueOnce([{ id: 9, product_id: 5, stop_order_type: "stop_loss_order" }])
        .mockResolvedValueOnce([]),
      cancelOrder: vi.fn().mockResolvedValue({}),
    };
    const pm = new PositionManager(mockDelta as any, { db: { prepare: vi.fn().mockReturnValue({ run: vi.fn() }) } } as any);
    const result = await pm.cancelResidualOrders(5);
    expect(mockDelta.cancelOrder).toHaveBeenCalledWith(9);
    expect(mockDelta.getOpenOrders).toHaveBeenCalledTimes(2);
    expect(result.remaining).toBe(0);
  });

  it("keeps remaining count when cancellation fails", async () => {
    const mockDelta = {
      getOpenOrders: vi.fn().mockResolvedValue([{ id: 9, product_id: 5, stop_order_type: "stop_loss_order" }]),
      cancelOrder: vi.fn().mockRejectedValue(new Error("cancel failed")),
    };
    const pm = new PositionManager(mockDelta as any, { db: { prepare: vi.fn() } } as any);
    const result = await pm.cancelResidualOrders(5);
    expect(result.remaining).toBe(-1);
    expect(result.error).toBe("cancel failed");
  });
});

describe("PositionManager emergency close", () => {
  it("closes full size and confirms zero remaining", async () => {
    const mockDelta = {
      getPositions: vi.fn()
        .mockResolvedValueOnce([{ product_symbol: "SOLUSD", size: "-2" }])
        .mockResolvedValueOnce([]),
      getProductBySymbol: vi.fn().mockResolvedValue({ id: 99, symbol: "SOLUSD" }),
      placeOrder: vi.fn().mockResolvedValue({ state: "closed" }),
    };
    const mockDb = {
      db: {
        prepare: vi.fn().mockReturnValue({ run: vi.fn(), get: vi.fn(), all: vi.fn() }),
      },
    };
    const pm = new PositionManager(mockDelta as any, mockDb as any);
    const result = await pm.emergencyClose("SOLUSD");
    expect(result.success).toBe(true);
    expect(result.remaining).toBe(0);
    expect(mockDelta.placeOrder).toHaveBeenCalledWith(expect.objectContaining({
      side: "buy",
      reduce_only: "true",
      size: 2,
    }));
  });

  it("closes a quantity-only position through the reduce-only order path", async () => {
    const mockDelta = {
      getPositions: vi.fn()
        .mockResolvedValueOnce([{ product_symbol: "SOLUSD", quantity: "-3" }])
        .mockResolvedValueOnce([{ product_symbol: "SOLUSD", quantity: "0" }]),
      getProductBySymbol: vi.fn().mockResolvedValue({ id: 99, symbol: "SOLUSD" }),
      placeOrder: vi.fn().mockResolvedValue({ state: "closed" }),
    };
    const mockDb = { db: { prepare: vi.fn().mockReturnValue({ run: vi.fn(), all: vi.fn().mockReturnValue([]) }) } };
    const pm = new PositionManager(mockDelta as any, mockDb as any);
    const result = await pm.emergencyClose("SOLUSD");
    expect(result.success).toBe(true);
    expect(result.remaining).toBe(0);
    expect(mockDelta.placeOrder).toHaveBeenCalledTimes(1);
    expect(mockDelta.placeOrder).toHaveBeenCalledWith(expect.objectContaining({
      product_id: 99,
      side: "buy",
      order_type: "market_order",
      reduce_only: "true",
      size: 3,
    }));
  });

  it("reports partial close failure", async () => {
    const mockDelta = {
      getPositions: vi.fn()
        .mockResolvedValueOnce([{ product_symbol: "SOLUSD", size: "-2" }])
        .mockResolvedValueOnce([{ product_symbol: "SOLUSD", size: "-0.5" }]),
      getProductBySymbol: vi.fn().mockResolvedValue({ id: 99 }),
      placeOrder: vi.fn().mockResolvedValue({}),
    };
    const mockDb = { db: { prepare: vi.fn().mockReturnValue({ run: vi.fn() }) } };
    const pm = new PositionManager(mockDelta as any, mockDb as any);
    const result = await pm.emergencyClose("SOLUSD");
    expect(result.success).toBe(false);
    expect(result.remaining).toBe(0.5);
    expect(result.error).toBe("PARTIAL_OR_FAILED_CLOSE");
  });
});
