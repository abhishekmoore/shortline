import Database from "better-sqlite3";
import { config } from "../config.js";
import { logger } from "../logger.js";
import fs from "fs";
import path from "path";

export class DatabaseManager {
  db: Database.Database;

  constructor() {
    const dir = path.dirname(config.DATABASE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    this.db = new Database(config.DATABASE_PATH);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.initSchema();
    logger.info("Database ready");
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS positions (
        id INTEGER PRIMARY KEY,
        symbol TEXT NOT NULL,
        side TEXT NOT NULL CHECK(side = 'SHORT'),
        quantity REAL NOT NULL,
        entry_price REAL,
        leverage INTEGER,
        margin REAL,
        status TEXT NOT NULL DEFAULT 'open',
        opened_at TEXT DEFAULT CURRENT_TIMESTAMP,
        closed_at TEXT,
        UNIQUE(symbol, status)
      );

      CREATE TABLE IF NOT EXISTS orders (
        id INTEGER PRIMARY KEY,
        client_order_id TEXT UNIQUE,
        exchange_id TEXT,
        symbol TEXT,
        side TEXT,
        type TEXT,
        quantity REAL,
        price REAL,
        status TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS candidates (
        id INTEGER PRIMARY KEY,
        symbol TEXT,
        score REAL,
        decision TEXT,
        reasons TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY,
        event_id TEXT,
        component TEXT,
        severity TEXT,
        message TEXT,
        symbol TEXT,
        correlation_id TEXT,
        data TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );

      CREATE TABLE IF NOT EXISTS position_lock (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        locked INTEGER NOT NULL DEFAULT 0,
        holder TEXT,
        acquired_at TEXT
      );
      INSERT OR IGNORE INTO position_lock (id, locked) VALUES (1, 0);
    `);
  }

  tryAcquirePositionLock(holder: string): boolean {
    const result = this.db.prepare(`
      UPDATE position_lock SET locked = 1, holder = ?, acquired_at = CURRENT_TIMESTAMP
      WHERE id = 1 AND locked = 0
    `).run(holder);
    return result.changes === 1;
  }

  releasePositionLock(): void {
    this.db.prepare(`UPDATE position_lock SET locked = 0, holder = NULL WHERE id = 1`).run();
  }
}
