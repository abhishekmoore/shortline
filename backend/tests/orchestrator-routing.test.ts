import { describe, it, expect } from "vitest";
import { shouldRouteToTrap } from "../src/orchestrator.js";

describe("early momentum routing", () => {
  it("routes a normal technical SHORT to TrapAuditor", () => {
    expect(shouldRouteToTrap("SHORT", false)).toBe(true);
  });

  it("routes an early-momentum candidate even when TechnicalShort returns WAIT", () => {
    expect(shouldRouteToTrap("WAIT", true)).toBe(true);
  });

  it("rejects a normal candidate when TechnicalShort returns WAIT", () => {
    expect(shouldRouteToTrap("WAIT", false)).toBe(false);
  });
});
