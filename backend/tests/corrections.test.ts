import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import { DatabaseManager } from "../src/db/schema.js";
import { createSession, getSession, destroySession, clearSessionCache } from "../src/auth.js";
import { evaluateProtection } from "../src/position/manager.js";

describe("position lock", () => {
  it("acquires, blocks a second holder, then allows reacquire after release", () => {
    const db = new DatabaseManager();
    expect(db.tryAcquirePositionLock("a")).toBe(true);
    expect(db.tryAcquirePositionLock("b")).toBe(false);
    db.releasePositionLock();
    expect(db.tryAcquirePositionLock("b")).toBe(true);
  });
});

describe("session persistence", () => {
  const path = `/tmp/shortline-session-${process.pid}.db`;
  beforeEach(() => {
    process.env.DATABASE_PATH = path;
    clearSessionCache();
  });
  afterEach(() => {
    clearSessionCache();
    for (const f of [path, path + "-wal", path + "-shm"]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
  });

  it("restores a session from sqlite after the memory cache is cleared", () => {
    const db = new DatabaseManager();
    const id = createSession("admin", db);
    clearSessionCache();
    expect(getSession(id)).toBeNull();
    expect(getSession(id, db)?.username).toBe("admin");
  });

  it("rejects an expired session and logout removes it", () => {
    const db = new DatabaseManager();
    const id = createSession("admin", db);
    db.db.prepare(`UPDATE sessions SET expires = ? WHERE id = ?`).run(Date.now() - 1000, id);
    clearSessionCache();
    expect(getSession(id, db)).toBeNull();
    const id2 = createSession("admin", db);
    destroySession(id2, db);
    clearSessionCache();
    expect(getSession(id2, db)).toBeNull();
  });
});

describe("protection verification", () => {
  it("requires reduce-only, matching product, active status and full size", () => {
    const position = { product_id: "12", size: "1.5" };
    const orders = [
      { product_id: 12, stop_order_type: "stop_loss_order", reduce_only: true, state: "open", size: "1.5", stop_price: "110" },
      { product_id: "12", stop_order_type: "take_profit_order", reduce_only: "true", status: "open", size: "1.5", stop_price: "90" },
    ];
    const result = evaluateProtection(position, orders);
    expect(result.verified).toBe(true);
    expect(result.status).toBe("VERIFIED");
  });

  it("does not verify partial coverage or a different product", () => {
    const position = { product_id: 5, size: 2 };
    const orders = [
      { product_id: 5, stop_order_type: "stop_loss_order", reduce_only: "true", state: "open", size: "1" },
      { product_id: 9, stop_order_type: "take_profit_order", reduce_only: true, state: "open", size: "2" },
    ];
    const result = evaluateProtection(position, orders);
    expect(result.verified).toBe(false);
    expect(result.status).toBe("UNVERIFIED");
  });
});
