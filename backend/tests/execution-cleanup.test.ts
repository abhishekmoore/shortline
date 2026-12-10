import { describe, it, expect } from "vitest";
import os from "os";
import path from "path";
import { DatabaseManager } from "../src/db/schema.js";
import { Orchestrator } from "../src/orchestrator.js";
import { positionSize } from "../src/position/manager.js";

function tempDb() {
  return path.join(os.tmpdir(), `shortline-final-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
}

describe("execution cleanup ownership", () => {
  it("releases only the owned generation after a validated flat snapshot", async () => {
    const db = new DatabaseManager(tempDb());
    db.tryAcquirePositionLock("execution");
    const generation = db.getPositionLock().generation;
    const o = new Orchestrator({ delta: { getPositions: async () => [], getOpenOrders: async () => [] }, db });
    (o as any).executionInProgress = true;
    const result = await o.finalizeExecution(generation);
    expect(result).toBe("released");
    expect(db.isPositionLockHeld()).toBe(false);
    expect((o as any).executionInProgress).toBe(false);
    db.db.close();
  });

  it("does not release a newer lock acquired after the execution snapshot", async () => {
    const db = new DatabaseManager(tempDb());
    db.tryAcquirePositionLock("execution");
    const owned = db.getPositionLock().generation;
    const o = new Orchestrator({
      delta: {
        getPositions: async () => {
          db.releasePositionLock("swap");
          db.tryAcquirePositionLock("newer");
          return [];
        },
        getOpenOrders: async () => [],
      },
      db,
    });
    const result = await o.finalizeExecution(owned);
    expect(result).toBe("held");
    expect(db.isPositionLockHeld()).toBe(true);
    expect(db.getPositionLock().generation).toBeGreaterThan(owned);
    expect(o.getStatus().entriesEnabled).toBe(false);
    db.db.close();
  });

  it("keeps the lock on malformed positions, orders, and query failures", async () => {
    const cases = [
      { getPositions: async () => [{ size: "2abc" }], getOpenOrders: async () => [] },
      { getPositions: async () => null, getOpenOrders: async () => [] },
      { getPositions: async () => [], getOpenOrders: async () => null },
      { getPositions: async () => [], getOpenOrders: async () => [{ state: "open" }] },
      { getPositions: async () => { throw new Error("timeout"); }, getOpenOrders: async () => [] },
    ];
    for (const delta of cases) {
      const db = new DatabaseManager(tempDb());
      db.tryAcquirePositionLock("execution");
      const generation = db.getPositionLock().generation;
      const o = new Orchestrator({ delta, db });
      (o as any).executionInProgress = true;
      const result = await o.finalizeExecution(generation);
      expect(result).toBe("blocked");
      expect(db.isPositionLockHeld()).toBe(true);
      expect(o.getStatus().entriesEnabled).toBe(false);
      expect((o as any).executionInProgress).toBe(false);
      db.db.close();
    }
  });
});

describe("protective order size validation", () => {
  it("uses size or quantity and rejects malformed values", () => {
    expect(positionSize({ size: "2" })).toBe(2);
    expect(positionSize({ quantity: "3" })).toBe(3);
    expect(positionSize({ size: "2abc" })).toBeNull();
    expect(positionSize({ quantity: "NaN" })).toBeNull();
    expect(positionSize({})).toBeNull();
  });
});
