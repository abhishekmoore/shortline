import { describe, it, expect } from "vitest";
import { Orchestrator } from "../src/orchestrator.js";
import { PositionManager } from "../src/position/manager.js";

describe("transition safety", () => {
  it("rejects START while STOPPING", async () => {
    const orch = new Orchestrator() as any;
    orch.state = "STOPPING";
    const result = await orch.start();
    expect(result.ok).toBe(false);
    expect(result.error).toBe("invalid_transition");
    expect(orch.state).toBe("STOPPING");
  });

  it("rejects START while PAUSING", async () => {
    const orch = new Orchestrator() as any;
    orch.state = "PAUSING";
    const result = await orch.start();
    expect(result.ok).toBe(false);
    expect(result.state).toBe("PAUSING");
  });

  it("rejects START while STARTING", async () => {
    const orch = new Orchestrator() as any;
    orch.state = "STARTING";
    const result = await orch.start();
    expect(result.ok).toBe(false);
    expect(result.error).toBe("invalid_transition");
  });

  it("rejects concurrent START while a transition lock is held", async () => {
    const orch = new Orchestrator() as any;
    orch.transitionLock = true;
    const result = await orch.start();
    expect(result.ok).toBe(false);
    expect(result.error).toBe("transition_in_progress");
  });
});

describe("protection verification", () => {
  it("does not claim protection verified when the order API fails", async () => {
    const delta = { getOpenOrders: async () => { throw new Error("timeout"); } } as any;
    const db = { db: { prepare: () => ({ get: () => ({ c: 0 }), all: () => [], run: () => {} }) } } as any;
    const pm = new PositionManager(delta, db);
    const result = await pm.verifyProtectiveOrders(1, 1);
    expect(result.verified).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
