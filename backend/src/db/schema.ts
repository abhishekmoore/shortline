import Database from "better-sqlite3";
import { config } from "../config.js";
import { logger } from "../logger.js";
import fs from "fs";
import path from "path";

export class DatabaseManager {
  db: Database.Database;

  constructor(dbPath = config.DATABASE_PATH) {
    const dir = path.dirname(dbPath);
    if (dbPath !== ":memory:" && !fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.initSchema();
    this.db.exec(`CREATE TABLE IF NOT EXISTS scalp_signals (signal_id TEXT PRIMARY KEY, symbol TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP)`);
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
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL,
        expires INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS bot_order_history (
        exchange_order_id TEXT PRIMARY KEY,
        position_id TEXT NOT NULL,
        symbol TEXT,
        side TEXT,
        order_type TEXT,
        role TEXT,
        timestamp TEXT,
        execution_price REAL,
        quantity REAL,
        filled_quantity REAL,
        remaining_quantity REAL,
        stop_loss REAL,
        take_profit REAL,
        fees REAL,
        status TEXT,
        source TEXT NOT NULL DEFAULT 'SHORTLINE BOT',
        strategy TEXT,
        raw_json TEXT,
        synced_at TEXT DEFAULT CURRENT_TIMESTAMP
      );

      INSERT OR IGNORE INTO position_lock (id, locked) VALUES (1, 0);
    `);
    const cols = this.db.prepare(`PRAGMA table_info(position_lock)`).all() as { name: string }[];
    if (!cols.some((c) => c.name === "generation")) {
      this.db.exec(`ALTER TABLE position_lock ADD COLUMN generation INTEGER NOT NULL DEFAULT 0`);
    }
  }

  createSession(id: string, username: string, expires: number): void {
    this.db.prepare(`INSERT OR REPLACE INTO sessions (id, username, expires) VALUES (?, ?, ?)`).run(id, username, expires);
  }

  getSession(id: string): { username: string; expires: number } | null {
    const row = this.db.prepare(`SELECT username, expires FROM sessions WHERE id = ?`).get(id) as { username: string; expires: number } | undefined;
    if (!row) return null;
    if (row.expires < Date.now()) {
      this.destroySession(id);
      return null;
    }
    return row;
  }

  destroySession(id: string): void {
    this.db.prepare(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  tryAcquirePositionLock(holder: string): boolean {
    const result = this.db.prepare(`
      UPDATE position_lock SET locked = 1, holder = ?, acquired_at = CURRENT_TIMESTAMP, generation = generation + 1
      WHERE id = 1 AND locked = 0
    `).run(holder);
    return result.changes === 1;
  }

  isPositionLockHeld(): boolean {
    const row = this.db.prepare(`SELECT locked FROM position_lock WHERE id = 1`).get() as { locked: number } | undefined;
    return !!row && row.locked === 1;
  }

  getPositionLock(): { locked: boolean; holder: string | null; acquiredAt: string | null; generation: number } {
    const row = this.db.prepare(`SELECT locked, holder, acquired_at, generation FROM position_lock WHERE id = 1`).get() as any;
    return { locked: row?.locked === 1, holder: row?.holder ?? null, acquiredAt: row?.acquired_at ?? null, generation: Number(row?.generation || 0) };
  }

  releaseIfGeneration(generation: number, reason = "released"): boolean {
    const result = this.db.prepare(`UPDATE position_lock SET locked = 0, holder = NULL WHERE id = 1 AND locked = 1 AND generation = ?`).run(generation);
    if (result.changes === 1) {
      this.db.prepare(`INSERT INTO audit_log (event_id, component, severity, message, data) VALUES (?, 'position-lock', 'info', ?, ?)`).run(
        `lock-${Date.now()}`,
        `lock released: ${reason}`,
        JSON.stringify({ reason, generation, at: new Date().toISOString() })
      );
      return true;
    }
    return false;
  }

  claimSignal(signalId: string, symbol: string): boolean {
    if (!signalId) return false;
    try {
      this.db.prepare(`INSERT INTO scalp_signals (signal_id, symbol) VALUES (?, ?)`).run(signalId, symbol);
      return true;
    } catch {
      return false;
    }
  }

  releasePositionLock(reason = "released"): void {
    const current = this.getPositionLock();
    this.releaseIfGeneration(current.generation, reason);
  }
}
