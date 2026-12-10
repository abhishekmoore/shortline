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
      verifyProtectiveOrders: vi.fn().mockResolvedValue({ slPresent: true, tpPresent: true }),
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
      verifyProtectiveOrders: vi.fn().mockResolvedValue({ slPresent: false, tpPresent: true }),
    };
    const engine = new ExecutionEngine(mockClient as any, mockPositions as any);
    const plan = { symbol: "SOLUSD", productId: 1, side: "SHORT" as const, entryPrice: 100, stopLoss: 105, takeProfit: 95, quantity: 1, leverage: 3, allocatedMargin: 10, notional: 30, estimatedRisk: 5, clientOrderId: "x" };
    const result = await engine.executeShort(plan);
    expect(result.success).toBe(false);
    expect(result.error).toBe("PROTECTIVE_ORDERS_NOT_CONFIRMED");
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
