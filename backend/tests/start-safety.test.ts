import { describe, it, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseManager } from "../src/db/schema.js";
import { Orchestrator } from "../src/orchestrator.js";

function tempDb() {
  return path.join(os.tmpdir(), `shortline-start-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
}

function orch(delta: any, db: DatabaseManager) {
  return new Orchestrator({ delta, db });
}

describe("Orchestrator START safety", () => {
  it("blocks START on invalid positions with no lock", async () => {
    const db = new DatabaseManager(tempDb());
    const o = orch({ getPositions: async () => null, getOpenOrders: async () => [] }, db);
    const result = await o.start();
    expect(result.ok).toBe(false);
    expect(o.getStatus().entriesEnabled).toBe(false);
    expect(o.getStatus().tradingEnabled).toBe(false);
    db.db.close();
  });

  it("blocks START on invalid orders with no lock", async () => {
    const db = new DatabaseManager(tempDb());
    const o = orch({ getPositions: async () => [], getOpenOrders: async () => null }, db);
    const result = await o.start();
    expect(result.ok).toBe(false);
    expect(o.getStatus().entriesEnabled).toBe(false);
    expect(o.getStatus().tradingEnabled).toBe(false);
    db.db.close();
  });

  it("blocks START on missing size and malformed numeric strings", async () => {
    const values = [{}, { size: "2abc" }, { size: "NaN" }, { size: "" }, { size: "Infinity" }];
    for (const position of values) {
      const db = new DatabaseManager(tempDb());
      const o = orch({ getPositions: async () => [position], getOpenOrders: async () => [] }, db);
      const result = await o.start();
      expect(result.ok).toBe(false);
      expect(o.getStatus().entriesEnabled).toBe(false);
      expect(o.getStatus().tradingEnabled).toBe(false);
      db.db.close();
    }
  });

  it("enables entries only after a valid flat reconciliation with no lock", async () => {
    const db = new DatabaseManager(tempDb());
    const delta = {
      getPositions: async () => [],
      getOpenOrders: async () => [],
      getWalletBalances: async () => [],
    };
    const o = orch(delta, db);
    const result = await o.start();
    expect(result.ok).toBe(true);
    expect(o.getStatus().entriesEnabled).toBe(true);
    await o.stop();
    db.db.close();
  });

  it("keeps entries disabled for an open position or unresolved order", async () => {
    const cases = [
      { getPositions: async () => [{ symbol: "REDUSD", size: "1" }], getOpenOrders: async () => [] },
      { getPositions: async () => [], getOpenOrders: async () => [{ id: 1 }] },
    ];
    for (const delta of cases) {
      const db = new DatabaseManager(tempDb());
      const o = orch(delta, db);
      const result = await o.start();
      expect(result.ok).toBe(true);
      expect(o.getStatus().entriesEnabled).toBe(false);
      expect(o.getStatus().tradingEnabled).toBe(false);
      await o.stop();
      db.db.close();
    }
  });

  it("keeps entries disabled and exposure uncertain on exchange timeout", async () => {
    const db = new DatabaseManager(tempDb());
    const o = orch({ getPositions: async () => { throw new Error("timeout"); }, getOpenOrders: async () => [] }, db);
    const result = await o.start();
    expect(result.ok).toBe(false);
    expect(o.getStatus().entriesEnabled).toBe(false);
    expect(o.getStatus().exposureUncertain).toBe(true);
    db.db.close();
  });

  it("keeps entries disabled when a held lock is otherwise flat", async () => {
    const db = new DatabaseManager(tempDb());
    db.tryAcquirePositionLock("orchestrator");
    const o = orch({ getPositions: async () => [], getOpenOrders: async () => [] }, db);
    const result = await o.start();
    expect(result.ok).toBe(true);
    expect(o.getStatus().entriesEnabled).toBe(false);
    expect(o.getStatus().tradingEnabled).toBe(false);
    await o.stop();
    db.db.close();
  });

  it("does not release a newer lock generation during reconciliation", async () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    db.tryAcquirePositionLock("old");
    db.db.prepare(`INSERT INTO positions (symbol, side, quantity, entry_price, status) VALUES ('REDUSD', 'SHORT', 1, 1, 'open')`).run();
    const delta = {
      getPositions: async () => {
        db.releasePositionLock("swap");
        db.tryAcquirePositionLock("new");
        return [];
      },
      getOpenOrders: async () => [],
    };
    const o = orch(delta, db);
    const result = await o.start();
    expect(result.ok).toBe(true);
    expect(o.getStatus().entriesEnabled).toBe(false);
    expect(db.isPositionLockHeld()).toBe(true);
    const open = db.db.prepare(`SELECT COUNT(*) as c FROM positions WHERE status = 'open'`).get() as { c: number };
    expect(open.c).toBe(1);
    await o.stop();
    db.db.close();
    fs.unlinkSync(dbPath);
  });
});
