import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseManager } from "../src/db/schema.js";
import { PositionManager } from "../src/position/manager.js";

function tempDb() {
  return path.join(os.tmpdir(), `shortline-lock-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
}

describe("lock reconciliation", () => {
  it("releases a stale lock when the exchange is flat", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const pm = new PositionManager({ getPositions: async () => [], getOpenOrders: async () => [] } as any, db);
    const result = await pm.reconcileLock("startup_exchange_flat");
    expect(result.action).toBe("released");
    expect(db.isPositionLockHeld()).toBe(false);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("keeps the lock when an exchange position is open", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const pm = new PositionManager({ getPositions: async () => [{ size: "-2" }], getOpenOrders: async () => [] } as any, db);
    expect((await pm.reconcileLock("check")).action).toBe("held");
    expect(db.isPositionLockHeld()).toBe(true);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("keeps the lock when an open order exists without a position", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const pm = new PositionManager({ getPositions: async () => [], getOpenOrders: async () => [{ id: 1, state: "open" }] } as any, db);
    expect((await pm.reconcileLock("check")).action).toBe("held");
    expect(db.isPositionLockHeld()).toBe(true);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("releases after a rejected or cancelled outcome once the exchange is flat", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const pm = new PositionManager({ getPositions: async () => [], getOpenOrders: async () => [] } as any, db);
    expect((await pm.reconcileLock("rejected_order_flat")).action).toBe("released");
    expect(db.isPositionLockHeld()).toBe(false);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("keeps the lock on a partial fill", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const pm = new PositionManager({ getPositions: async () => [{ size: "-0.5" }], getOpenOrders: async () => [] } as any, db);
    expect((await pm.reconcileLock("partial")).action).toBe("held");
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("fails closed on API timeout or unavailable exchange", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const pm = new PositionManager({ getPositions: async () => { throw new Error("timeout"); }, getOpenOrders: async () => [] } as any, db);
    const result = await pm.reconcileLock("timeout");
    expect(result.action).toBe("blocked");
    expect(db.isPositionLockHeld()).toBe(true);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("recovers a persisted stale lock after restart", async () => {
    const dbPath = tempDb();
    const first = new DatabaseManager(dbPath);
    first.tryAcquirePositionLock("orchestrator");
    first.db.close();
    const restarted = new DatabaseManager(dbPath);
    expect(restarted.isPositionLockHeld()).toBe(true);
    const pm = new PositionManager({ getPositions: async () => [], getOpenOrders: async () => [] } as any, restarted);
    expect((await pm.reconcileLock("restart_flat")).action).toBe("released");
    expect(restarted.isPositionLockHeld()).toBe(false);
    restarted.db.close();
    fs.unlinkSync(dbPath);
  });

  it("allows only one of two concurrent acquire attempts", () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    expect(db.tryAcquirePositionLock("a")).toBe(true);
    expect(db.tryAcquirePositionLock("b")).toBe(false);
    db.db.close();
    fs.unlinkSync(dbPath);
  });
});
