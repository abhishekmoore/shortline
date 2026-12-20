import { describe, it, expect } from "vitest";
import { sizePosition } from "../src/execution/sizing.js";
import { TradePlanner } from "../src/execution/planner.js";

describe("product contract validation", () => {
  const planner = new TradePlanner({} as any);
  const valid = { contract_value: "10", minimum_order_size: "1", quantity_precision: 0, max_leverage: 3, tick_size: "0.0001", price_precision: 4 };

  it("rejects a missing product", async () => {
    const result = await planner.plan("REDUSD", 1, 0.08, 0.001, 98, null, 98);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("PRODUCT_LOOKUP_FAILED");
  });

  it("rejects a missing contract_value", async () => {
    const result = await planner.plan("REDUSD", 1, 0.08, 0.001, 98, { ...valid, contract_value: undefined } as any, 98);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("INVALID_CONTRACT_VALUE");
  });

  it("rejects an invalid contract_value", async () => {
    for (const contract_value of ["0", "-1", "abc"]) {
      const result = await planner.plan("REDUSD", 1, 0.08, 0.001, 98, { ...valid, contract_value } as any, 98);
      expect(result.ok).toBe(false);
    }
  });

  it("rejects invalid tick metadata", async () => {
    const result = await planner.plan("REDUSD", 1, 0.08, 0.001, 98, { ...valid, tick_size: "0" } as any, 98);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("INVALID_TICK_SIZE");
  });

  it("requires scalp candles before any order plan is created", async () => {
    const result = await planner.plan("REDUSD", 1, 0.08, 0.001, 98, valid as any, 98);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("SCALP_DATA_REQUIRED");
  });
});

describe("risk and margin sizing", () => {
  it("respects both the 1% risk cap and the 5% margin cap", () => {
    const r = sizePosition({
      equity: 100, available: 100, entryPrice: 1, stopLoss: 1.02,
      leverage: 3, marginFraction: 0.05, riskFraction: 0.01,
      contractValue: 1, minSize: 0.001, quantityPrecision: 3,
      feeRate: 0.0005, slippageRate: 0.0005,
    });
    expect(r.ok).toBe(true);
    expect(r.estimatedRisk).toBeLessThanOrEqual(1 + 1e-8);
    expect(r.actualMargin).toBeLessThanOrEqual(5 + 1e-8);
  });
});
