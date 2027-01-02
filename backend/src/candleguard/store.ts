import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import { candleguardConfig } from "./config.js";

export class CandleguardStore {
  db: Database.Database;
  constructor(file = candleguardConfig.databasePath) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cg_cycles (
        id TEXT PRIMARY KEY,
        symbol TEXT NOT NULL,
        direction TEXT NOT NULL,
        reference_close REAL NOT NULL,
        state TEXT NOT NULL,
        entry_price REAL,
        entry_qty REAL,
        hedge_price REAL,
        hedge_qty REAL,
        payload TEXT,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS cg_signals (
        id INTEGER PRIMARY KEY,
        symbol TEXT,
        direction TEXT,
        reference_close REAL,
        body_ratio REAL,
        status TEXT,
        reason TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS cg_processed (
        symbol TEXT PRIMARY KEY,
        candle_time INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS cg_events (
        id INTEGER PRIMARY KEY,
        cycle_id TEXT,
        event TEXT,
        details TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS cg_recovery_ledger (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        outstanding_loss_usd REAL NOT NULL DEFAULT 0,
        cumulative_realized_pnl_usd REAL NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      INSERT OR IGNORE INTO cg_recovery_ledger (id, outstanding_loss_usd, cumulative_realized_pnl_usd) VALUES (1, 0, 0);
      CREATE TABLE IF NOT EXISTS cg_trade_fills (
        exchange_fill_id TEXT PRIMARY KEY,
        cycle_id TEXT NOT NULL,
        realized_pnl_usd REAL NOT NULL,
        fee_usd REAL NOT NULL DEFAULT 0,
        occurred_at TEXT NOT NULL
      );
    `);
    const cols = this.db.prepare(`PRAGMA table_info(cg_signals)`).all() as { name: string }[];
    if (!cols.some((c) => c.name === "candle_time")) this.db.exec(`ALTER TABLE cg_signals ADD COLUMN candle_time INTEGER`);
    this.db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS cg_signals_symbol_candle ON cg_signals(symbol, candle_time) WHERE candle_time IS NOT NULL`);
  }
  saveCycle(cycle: any) {
    this.db.prepare(`INSERT INTO cg_cycles (id, symbol, direction, reference_close, state, entry_price, entry_qty, hedge_price, hedge_qty, payload, updated_at)
      VALUES (@id, @symbol, @direction, @referenceClose, @state, @entryPrice, @entryQty, @hedgePrice, @hedgeQty, @payload, CURRENT_TIMESTAMP)
      ON CONFLICT(id) DO UPDATE SET state=excluded.state, entry_price=excluded.entry_price, entry_qty=excluded.entry_qty, hedge_price=excluded.hedge_price, hedge_qty=excluded.hedge_qty, payload=excluded.payload, updated_at=CURRENT_TIMESTAMP`)
      .run({ ...cycle, payload: JSON.stringify(cycle) });
  }
  active() { return this.db.prepare(`SELECT * FROM cg_cycles WHERE state NOT IN ('CLOSED') ORDER BY updated_at DESC LIMIT 1`).get(); }
  // Query errors are intentionally not swallowed: the API layer turns them into a 500 with the
  // error message, so a broken database can never masquerade as "no data yet".
  signals(limit = 100) {
    return this.db.prepare(`SELECT * FROM cg_signals ORDER BY id DESC LIMIT ?`).all(limit) ?? [];
  }
  cycles(limit = 100) {
    return this.db.prepare(`SELECT * FROM cg_cycles ORDER BY updated_at DESC LIMIT ?`).all(limit) ?? [];
  }
  recordSignal(row: any) { this.persistSignal(row); }
  persistSignal(row: any): { inserted: boolean; processed: boolean } {
    const tx = this.db.transaction(() => {
      const existing = row.candleTime == null ? null : this.db.prepare(`SELECT 1 FROM cg_signals WHERE symbol=? AND candle_time=?`).get(row.symbol, row.candleTime);
      const processed = this.db.prepare(`SELECT candle_time FROM cg_processed WHERE symbol=?`).get(row.symbol) as { candle_time: number } | undefined;
      if (existing) return { inserted: false, processed: Boolean(processed && processed.candle_time >= row.candleTime) };
      this.db.prepare(`INSERT INTO cg_signals (symbol, direction, reference_close, body_ratio, status, reason, candle_time) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(row.symbol, row.direction, row.referenceClose, row.bodyRatio, row.status, row.reason, row.candleTime ?? null);
      if (row.candleTime != null) this.db.prepare(`INSERT INTO cg_processed (symbol, candle_time) VALUES (?, ?) ON CONFLICT(symbol) DO UPDATE SET candle_time=MAX(candle_time, excluded.candle_time)`).run(row.symbol, row.candleTime);
      return { inserted: true, processed: true };
    });
    return tx();
  }
  event(cycleId: string, event: string, details: unknown) { this.db.prepare(`INSERT INTO cg_events (cycle_id, event, details) VALUES (?, ?, ?)`).run(cycleId, event, JSON.stringify(details)); }
  processed(): Map<string, number> {
    const rows = this.db.prepare(`SELECT symbol, candle_time FROM cg_processed`).all() as { symbol: string; candle_time: number }[];
    return new Map(rows.map((r) => [r.symbol, r.candle_time]));
  }
  markProcessed(symbol: string, candleTime: number) {
    this.db.prepare(`INSERT INTO cg_processed (symbol, candle_time) VALUES (?, ?) ON CONFLICT(symbol) DO UPDATE SET candle_time=excluded.candle_time`).run(symbol, candleTime);
  }

  recoveryLedger() {
    return this.db.prepare(`SELECT outstanding_loss_usd AS outstandingLossUsd, cumulative_realized_pnl_usd AS cumulativeRealizedPnlUsd, updated_at AS updatedAt FROM cg_recovery_ledger WHERE id=1`).get() as { outstandingLossUsd: number; cumulativeRealizedPnlUsd: number; updatedAt: string };
  }

  /** Idempotent fill accounting: duplicate exchange fill IDs can never double-count P&L. */
  recordRealizedFill(fill: { exchangeFillId: string; cycleId: string; realizedPnlUsd: number; feeUsd?: number; occurredAt: string }) {
    if (!fill.exchangeFillId || !fill.cycleId || !Number.isFinite(fill.realizedPnlUsd) || !Number.isFinite(fill.feeUsd ?? 0)) throw new Error("REALIZED_FILL_INVALID");
    const tx = this.db.transaction(() => {
      const inserted = this.db.prepare(`INSERT OR IGNORE INTO cg_trade_fills (exchange_fill_id, cycle_id, realized_pnl_usd, fee_usd, occurred_at) VALUES (?, ?, ?, ?, ?)`)
        .run(fill.exchangeFillId, fill.cycleId, fill.realizedPnlUsd, fill.feeUsd ?? 0, fill.occurredAt);
      if (!inserted.changes) return { inserted: false, ledger: this.recoveryLedger() };
      const net = fill.realizedPnlUsd - (fill.feeUsd ?? 0);
      // Bind net P&L as a value. "net" is a local variable, not a SQLite column.
      // A negative net result increases the outstanding recovery balance.
      this.db.prepare(`UPDATE cg_recovery_ledger
        SET outstanding_loss_usd=MAX(0, outstanding_loss_usd-?),
            cumulative_realized_pnl_usd=cumulative_realized_pnl_usd+?,
            updated_at=CURRENT_TIMESTAMP
        WHERE id=1`).run(net, net);
      return { inserted: true, ledger: this.recoveryLedger() };
    });
    return tx();
  }

  tradeFills(limit = 100) {
    return this.db.prepare(`SELECT * FROM cg_trade_fills ORDER BY occurred_at DESC LIMIT ?`).all(limit);
  }
}

