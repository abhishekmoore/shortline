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

  it("blocks missing, malformed, and invalid position or order responses", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const cases = [
      { getPositions: async () => [{ size: null }], getOpenOrders: async () => [] },
      { getPositions: async () => [{ size: "bad" }], getOpenOrders: async () => [] },
      { getPositions: async () => null, getOpenOrders: async () => [] },
      { getPositions: async () => [], getOpenOrders: async () => null },
    ];
    for (const client of cases) {
      const result = await new PositionManager(client as any, db).reconcileLock("invalid");
      expect(result.action).toBe("blocked");
      expect(db.isPositionLockHeld()).toBe(true);
    }
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("does not release a newer lock generation", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("old");
    const first = db.getPositionLock().generation;
    db.releasePositionLock("manual");
    db.tryAcquirePositionLock("new");
    const newer = db.getPositionLock().generation;
    expect(newer).toBeGreaterThan(first);
    expect(db.releaseIfGeneration(first, "stale_snapshot")).toBe(false);
    expect(db.isPositionLockHeld()).toBe(true);
    expect(db.getPositionLock().generation).toBe(newer);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("does not release while execution is in progress", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const pm = new PositionManager({ getPositions: async () => [], getOpenOrders: async () => [] } as any, db);
    const result = await pm.reconcileLock("cycle", true);
    expect(result.action).toBe("blocked");
    expect(result.reason).toBe("EXECUTION_IN_PROGRESS");
    expect(db.isPositionLockHeld()).toBe(true);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("rejects malformed numeric strings and invalid shapes", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("orchestrator");
    const cases = ["2abc", "NaN", "", "  ", "1e2", "Infinity"];
    for (const size of cases) {
      const result = await new PositionManager({ getPositions: async () => [{ size }], getOpenOrders: async () => [] } as any, db).reconcileLock("bad");
      expect(result.action).toBe("blocked");
    }
    const missing = await new PositionManager({ getPositions: async () => [{}], getOpenOrders: async () => [] } as any, db).reconcileLock("missing");
    expect(missing.action).toBe("blocked");
    const shape = await new PositionManager({ getPositions: async () => "nope", getOpenOrders: async () => [] } as any, db).reconcileLock("shape");
    expect(shape.action).toBe("blocked");
    expect(db.isPositionLockHeld()).toBe(true);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("fails closed on invalid data even when no lock exists", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    const pm = new PositionManager({ getPositions: async () => [{ size: "2abc" }], getOpenOrders: async () => [] } as any, db);
    const recon = await pm.reconcile();
    expect(recon.flat).toBe(false);
    expect(recon.openPositions).toBe(-1);
    db.db.close();
    fs.unlinkSync(dbPath);
  });

  it("does not close local positions or release a newer lock generation", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("old");
    db.db.prepare(`INSERT INTO positions (symbol, side, quantity, entry_price, status) VALUES ('REDUSD', 'SHORT', 1, 1, 'open')`).run();
    const first = db.getPositionLock().generation;
    let started = false;
    const pm = new PositionManager({
      getPositions: async () => {
        started = true;
        db.releasePositionLock("swap");
        db.tryAcquirePositionLock("new");
        return [];
      },
      getOpenOrders: async () => [],
    } as any, db);
    const result = await pm.reconcileLock("stale_snapshot");
    expect(started).toBe(true);
    expect(result.action).toBe("held");
    expect(result.reason).toBe("lock_ownership_changed");
    expect(db.isPositionLockHeld()).toBe(true);
    expect(db.getPositionLock().generation).toBeGreaterThan(first);
    const open = db.db.prepare(`SELECT COUNT(*) as c FROM positions WHERE status = 'open'`).get() as { c: number };
    expect(open.c).toBe(1);
    db.db.close();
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
