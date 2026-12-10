import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { DatabaseManager } from "../src/db/schema.js";
import { createSession, getSession, destroySession, clearSessionCache } from "../src/auth.js";
import { evaluateProtection } from "../src/position/manager.js";
import { markPositionLockHeld } from "../src/orchestrator.js";

function tempDb() {
  return path.join(os.tmpdir(), `shortline-test-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
}

function cleanup(dbPath: string) {
  for (const f of [dbPath, dbPath + "-wal", dbPath + "-shm"]) {
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
}

describe("position lock", () => {
  it("acquires, blocks a second holder, then allows reacquire after release", () => {
    const dbPath = tempDb();
    const db = new DatabaseManager(dbPath);
    expect(db.tryAcquirePositionLock("a")).toBe(true);
    expect(db.tryAcquirePositionLock("b")).toBe(false);
    db.releasePositionLock();
    expect(db.tryAcquirePositionLock("b")).toBe(true);
    db.db.close();
    cleanup(dbPath);
  });
});

describe("session persistence", () => {
  let dbPath = "";
  beforeEach(() => {
    dbPath = tempDb();
    clearSessionCache();
  });
  afterEach(() => {
    clearSessionCache();
    cleanup(dbPath);
  });

  it("restores a session from an isolated sqlite file after the memory cache is cleared", () => {
    const db = new DatabaseManager(dbPath);
    const id = createSession("admin", db);
    clearSessionCache();
    expect(getSession(id)).toBeNull();
    expect(getSession(id, db)?.username).toBe("admin");
    db.db.close();
  });

  it("rejects an expired session and logout removes it", () => {
    const db = new DatabaseManager(dbPath);
    const id = createSession("admin", db);
    db.db.prepare(`UPDATE sessions SET expires = ? WHERE id = ?`).run(Date.now() - 1000, id);
    clearSessionCache();
    expect(getSession(id, db)).toBeNull();
    const id2 = createSession("admin", db);
    destroySession(id2, db);
    clearSessionCache();
    expect(getSession(id2, db)).toBeNull();
    db.db.close();
  });
});

describe("candidate trail", () => {
  it("sets overall status to WAITING when the position lock is held, not APPROVED", () => {
    const trail = { symbol: "SOLUSD", status: "APPROVED", steps: [] as any[] };
    markPositionLockHeld(trail);
    expect(trail.status).toBe("WAITING");
    expect(trail.status).not.toBe("APPROVED");
    expect(trail.steps.at(-1).reason).toBe("Single-position lock is already held");
  });
});

describe("protection verification", () => {
  const position = { product_id: "12", size: "1.5" };
  const valid = [
    { product_id: 12, side: "buy", stop_order_type: "stop_loss_order", reduce_only: true, state: "open", size: "1.5", stop_price: "110" },
    { product_id: "12", side: "buy", stop_order_type: "take_profit_order", reduce_only: "true", status: "open", size: "1.5", stop_price: "90" },
  ];

  it("verifies explicit active reduce-only buy orders that cover the short", () => {
    const result = evaluateProtection(position, valid);
    expect(result.verified).toBe(true);
    expect(result.status).toBe("VERIFIED");
  });

  it("does not treat missing status as active", () => {
    const orders = valid.map((o) => ({ ...o, state: undefined, status: undefined }));
    expect(evaluateProtection(position, orders).status).toBe("UNVERIFIED");
  });

  it("does not treat cancelled orders as active", () => {
    const orders = valid.map((o) => ({ ...o, state: "cancelled" }));
    expect(evaluateProtection(position, orders).status).toBe("UNVERIFIED");
  });

  it("rejects a sell-side order that would not close a short", () => {
    const orders = valid.map((o) => ({ ...o, side: "sell" }));
    expect(evaluateProtection(position, orders).status).toBe("UNVERIFIED");
  });

  it("does not verify partial coverage or a different product", () => {
    const pos = { product_id: 5, size: 2 };
    const orders = [
      { product_id: 5, side: "buy", stop_order_type: "stop_loss_order", reduce_only: "true", state: "open", size: "1" },
      { product_id: 9, side: "buy", stop_order_type: "take_profit_order", reduce_only: true, state: "open", size: "2" },
    ];
    expect(evaluateProtection(pos, orders).status).toBe("UNVERIFIED");
  });
});
