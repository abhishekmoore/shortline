import { describe, it, expect } from "vitest";
import { sizePosition } from "../src/execution/sizing.js";

describe("2% allocation sizing", () => {
  it("$100 equity at 3x allocates $2 margin and $6 notional", () => {
    const r = sizePosition({ equity: 100, available: 100, entryPrice: 1, leverage: 3, marginFraction: 0.02, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.allocatedMargin).toBe(2);
    expect(r.actualMargin).toBeLessThanOrEqual(2);
    expect(r.actualNotional).toBeLessThanOrEqual(6);
  });

  it("$98 equity at 3x allocates $1.96 margin and $5.88 notional", () => {
    const r = sizePosition({ equity: 98, available: 98, entryPrice: 1, leverage: 3, marginFraction: 0.02, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.allocatedMargin).toBeCloseTo(1.96, 2);
    expect(r.actualNotional).toBeLessThanOrEqual(5.88 + 1e-6);
  });

  it("$100 equity at 5x allocates $2 margin and $10 notional", () => {
    const r = sizePosition({ equity: 100, available: 100, entryPrice: 1, leverage: 5, marginFraction: 0.02, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.allocatedMargin).toBe(2);
    expect(r.actualNotional).toBeLessThanOrEqual(10);
  });

  it("uses contract value so a 10-coin contract does not become a $20 margin", () => {
    const r = sizePosition({ equity: 98, available: 98, entryPrice: 0.08, leverage: 3, marginFraction: 0.02, contractValue: 10, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.actualMargin).toBeLessThanOrEqual(98 * 0.02 + 1e-8);
    expect(r.quantity).toBeLessThan(74);
  });

  it("rejects when minimum contract size would exceed the 2% cap", () => {
    const r = sizePosition({ equity: 100, available: 100, entryPrice: 100, leverage: 3, marginFraction: 0.02, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("MIN_SIZE_EXCEEDS_CAP");
  });

  it("does not apply leverage twice", () => {
    const r = sizePosition({ equity: 100, available: 100, entryPrice: 2, leverage: 3, marginFraction: 0.02, contractValue: 1, minSize: 1, quantityPrecision: 0 });
    expect(r.ok).toBe(true);
    expect(r.actualNotional).toBeLessThanOrEqual(6);
    expect(r.actualMargin).toBeLessThanOrEqual(2);
  });
});
