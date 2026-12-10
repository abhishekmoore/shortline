import { describe, it, expect } from "vitest";
import os from "os";
import path from "path";
import { DatabaseManager } from "../src/db/schema.js";
import { Orchestrator } from "../src/orchestrator.js";

function tempDb() {
  return path.join(os.tmpdir(), `shortline-halt-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
}

describe("halt lock resolution", () => {
  it("releases an owned stale lock when halt confirms zero positions and orders", async () => {
    const db = new DatabaseManager(tempDb());
    db.tryAcquirePositionLock("orchestrator");
    const o = new Orchestrator({ delta: { getPositions: async () => [], getOpenOrders: async () => [] }, db });
    await o.stop();
    expect(db.isPositionLockHeld()).toBe(false);
    expect(o.getStatus().entriesEnabled).toBe(false);
    db.db.close();
  });

  it("preserves the lock when a position or order remains", async () => {
    for (const delta of [
      { getPositions: async () => [{ symbol: "REDUSD", size: "1" }], getOpenOrders: async () => [] },
      { getPositions: async () => [], getOpenOrders: async () => [{ id: 9 }] },
    ]) {
      const db = new DatabaseManager(tempDb());
      db.tryAcquirePositionLock("orchestrator");
      const o = new Orchestrator({ delta, db });
      await o.stop();
      expect(db.isPositionLockHeld()).toBe(true);
      expect(o.getStatus().entriesEnabled).toBe(false);
      db.db.close();
    }
  });

  it("preserves the lock on timeout or malformed exchange data", async () => {
    for (const delta of [
      { getPositions: async () => { throw new Error("timeout"); }, getOpenOrders: async () => [] },
      { getPositions: async () => [{ size: "2abc" }], getOpenOrders: async () => [] },
    ]) {
      const db = new DatabaseManager(tempDb());
      db.tryAcquirePositionLock("orchestrator");
      const o = new Orchestrator({ delta, db });
      await o.stop();
      expect(db.isPositionLockHeld()).toBe(true);
      expect(o.getStatus().entriesEnabled).toBe(false);
      db.db.close();
    }
  });

  it("enables entries on restart only after a successful flat reconciliation", async () => {
    const db = new DatabaseManager(tempDb());
    const o = new Orchestrator({ delta: { getPositions: async () => [], getOpenOrders: async () => [] }, db });
    const result = await o.start();
    expect(result.ok).toBe(true);
    expect(o.getStatus().entriesEnabled).toBe(true);
    await o.stop();
    db.db.close();
  });

  it("keeps entries disabled on restart with exposure or a held lock", async () => {
    const exposure = new DatabaseManager(tempDb());
    const exposed = new Orchestrator({ delta: { getPositions: async () => [{ symbol: "REDUSD", size: "1" }], getOpenOrders: async () => [] }, db: exposure });
    await exposed.start();
    expect(exposed.getStatus().entriesEnabled).toBe(false);
    await exposed.stop();
    exposure.db.close();

    const held = new DatabaseManager(tempDb());
    held.tryAcquirePositionLock("orchestrator");
    const locked = new Orchestrator({ delta: { getPositions: async () => [], getOpenOrders: async () => [] }, db: held });
    await locked.start();
    expect(locked.getStatus().entriesEnabled).toBe(false);
    await locked.stop();
    held.db.close();
  });

  it("does not release a newer lock generation", async () => {
    const db = new DatabaseManager(tempDb());
    db.tryAcquirePositionLock("old");
    const owned = db.getPositionLock().generation;
    const o = new Orchestrator({
      delta: {
        getPositions: async () => {
          db.releasePositionLock("swap");
          db.tryAcquirePositionLock("new");
          return [];
        },
        getOpenOrders: async () => [],
      },
      db,
    });
    await o.stop();
    expect(db.isPositionLockHeld()).toBe(true);
    expect(db.getPositionLock().generation).toBeGreaterThan(owned);
    expect(o.getStatus().entriesEnabled).toBe(false);
    db.db.close();
  });
});
