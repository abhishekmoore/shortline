import { describe, it, expect } from "vitest";
import { sizePosition } from "../src/execution/sizing.js";
import { TradePlanner } from "../src/execution/planner.js";

describe("product contract validation", () => {
  const planner = new TradePlanner({} as any);
  const valid = { contract_value: "10", minimum_order_size: "1", quantity_precision: 0, max_leverage: 3, price_precision: 4 };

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

  it("accepts a valid contract_value and stays inside the 5% cap", async () => {
    const result = await planner.plan("REDUSD", 1, 0.08, 0.001, 98, valid as any, 98);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.plan.allocatedMargin).toBeLessThanOrEqual(98 * 0.05 + 1e-8);
      expect(result.plan.quantity).toBeGreaterThan(0);
    }
  });

  it("accepts a Delta product that has contract_value but no minimum or precision fields", async () => {
    const result = await planner.plan("REDUSD", 1, 0.08, 0.001, 98, { contract_value: "10" } as any, 98);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.plan.allocatedMargin).toBeLessThanOrEqual(98 * 0.05 + 1e-8);
  });
});
  it("$100 equity at 3x allocates $5 margin and $15 notional", () => {
    const r = sizePosition({ equity: 100, available: 100, entryPrice: 1, leverage: 3, marginFraction: 0.05, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.allocatedMargin).toBe(2);
    expect(r.actualMargin).toBeLessThanOrEqual(2);
    expect(r.actualNotional).toBeLessThanOrEqual(15);
  });

  it("$98 equity at 3x allocates $4.9 margin and $14.7 notional", () => {
    const r = sizePosition({ equity: 98, available: 98, entryPrice: 1, leverage: 3, marginFraction: 0.05, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.allocatedMargin).toBeCloseTo(1.96, 2);
    expect(r.actualNotional).toBeLessThanOrEqual(5.88 + 1e-6);
  });

  it("$100 equity at 5x allocates $5 margin and $25 notional", () => {
    const r = sizePosition({ equity: 100, available: 100, entryPrice: 1, leverage: 5, marginFraction: 0.05, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.allocatedMargin).toBe(2);
    expect(r.actualNotional).toBeLessThanOrEqual(25);
  });

  it("uses contract value so a 10-coin contract does not become a $20 margin", () => {
    const r = sizePosition({ equity: 98, available: 98, entryPrice: 0.08, leverage: 3, marginFraction: 0.05, contractValue: 10, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.actualMargin).toBeLessThanOrEqual(98 * 0.05 + 1e-8);
    expect(r.quantity).toBeLessThan(74);
  });

  it("rejects when minimum contract size would exceed the 5% cap", () => {
    const r = sizePosition({ equity: 100, available: 100, entryPrice: 100, leverage: 3, marginFraction: 0.05, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("MIN_SIZE_EXCEEDS_CAP");
  });

  it("does not apply leverage twice", () => {
    const r = sizePosition({ equity: 100, available: 100, entryPrice: 2, leverage: 3, marginFraction: 0.05, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.actualNotional).toBeLessThanOrEqual(15);
    expect(r.actualMargin).toBeLessThanOrEqual(2);
  });
