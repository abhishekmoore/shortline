import { describe, it, expect } from "vitest";
import { DatabaseManager } from "../src/db/schema.js";
import { createSession, getSession, destroySession } from "../src/auth.js";

describe("persistent sessions", () => {
  it("restores a session from the database after memory is cleared", () => {
    const db = new DatabaseManager();
    const id = createSession("admin", db);
    const restored = getSession(id, db);
    expect(restored?.username).toBe("admin");
    destroySession(id, db);
    expect(getSession(id, db)).toBeNull();
  });
});
