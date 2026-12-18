import Database from "better-sqlite3";
import fs from "fs";
import path from "path";
import type { MissAnalysis, Opportunity, Recommendation, ResearchFinding } from "./types.js";

export class IntelligenceStore {
  db: Database.Database;

  constructor(dbPath = process.env.INTELLIGENCE_DATABASE_PATH || "./data/intelligence.db") {
    if (dbPath !== ":memory:") {
      const dir = path.dirname(dbPath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS opportunities (
        id INTEGER PRIMARY KEY,
        symbol TEXT NOT NULL,
        threshold REAL NOT NULL,
        move_pct REAL NOT NULL,
        high_time INTEGER NOT NULL,
        high_price REAL NOT NULL,
        detect_time INTEGER NOT NULL,
        detect_price REAL NOT NULL,
        volume REAL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        UNIQUE(symbol, high_time, threshold)
      );
      CREATE TABLE IF NOT EXISTS analyses (
        id INTEGER PRIMARY KEY,
        opportunity_id INTEGER NOT NULL,
        classification TEXT NOT NULL,
        scanner_decision TEXT,
        rejection_reason TEXT,
        entry_price REAL,
        stop_loss REAL,
        target REAL,
        net_rr REAL,
        mfe_pct REAL,
        mae_pct REAL,
        explanation TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY(opportunity_id) REFERENCES opportunities(id)
      );
      CREATE TABLE IF NOT EXISTS recommendations (
        id INTEGER PRIMARY KEY,
        version TEXT NOT NULL,
        problem TEXT NOT NULL,
        proposal TEXT NOT NULL,
        evidence_count INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        source TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
      CREATE TABLE IF NOT EXISTS agent_runs (
        id INTEGER PRIMARY KEY,
        agent TEXT NOT NULL,
        status TEXT NOT NULL,
        summary TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      );
    `);
  }

  saveOpportunity(o: Opportunity): number {
    this.db.prepare(`INSERT OR IGNORE INTO opportunities (symbol, threshold, move_pct, high_time, high_price, detect_time, detect_price, volume) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(o.symbol, o.threshold, o.movePct, o.highTime, o.highPrice, o.detectTime, o.detectPrice, o.volume);
    const row = this.db.prepare(`SELECT id FROM opportunities WHERE symbol = ? AND high_time = ? AND threshold = ?`).get(o.symbol, o.highTime, o.threshold) as { id: number };
    return row.id;
  }

  saveAnalysis(opportunityId: number, a: MissAnalysis): void {
    this.db.prepare(`INSERT INTO analyses (opportunity_id, classification, scanner_decision, rejection_reason, entry_price, stop_loss, target, net_rr, mfe_pct, mae_pct, explanation, evidence_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(opportunityId, a.classification, a.scannerDecision, a.rejectionReason, a.entry, a.stopLoss, a.target, a.netRR, a.mfePct, a.maePct, a.explanation, JSON.stringify(a.evidence));
  }

  saveRecommendation(r: Recommendation): void {
    const existing = this.db.prepare(`SELECT id FROM recommendations WHERE version = ?`).get(r.version);
    if (existing) return;
    this.db.prepare(`INSERT INTO recommendations (version, problem, proposal, evidence_count, status, source) VALUES (?, ?, ?, ?, ?, ?)`).run(r.version, r.problem, r.proposal, r.evidenceCount, r.status, r.source);
  }

  recordRun(agent: string, status: string, summary: string): void {
    this.db.prepare(`INSERT INTO agent_runs (agent, status, summary) VALUES (?, ?, ?)`).run(agent, status, summary);
  }

  overview() {
    const opp = this.db.prepare(`SELECT COUNT(*) AS n FROM opportunities`).get() as { n: number };
    const byClass = this.db.prepare(`SELECT classification, COUNT(*) AS n FROM analyses GROUP BY classification`).all() as { classification: string; n: number }[];
    const missed = byClass.filter((r) => !["CORRECT_REJECTION", "SCANNER_NOT_EVALUATED"].includes(r.classification)).reduce((s, r) => s + r.n, 0);
    const correct = byClass.find((r) => r.classification === "CORRECT_REJECTION")?.n ?? 0;
    const late = byClass.find((r) => r.classification === "LATE_DETECTION")?.n ?? 0;
    const pending = this.db.prepare(`SELECT COUNT(*) AS n FROM opportunities o LEFT JOIN analyses a ON a.opportunity_id = o.id WHERE a.id IS NULL`).get() as { n: number };
    const recs = this.db.prepare(`SELECT COUNT(*) AS n FROM recommendations`).get() as { n: number };
    return { opportunities: opp.n, missed, correctlyRejected: correct, lateDetections: late, awaitingAnalysis: pending.n, recommendations: recs.n, byClassification: byClass };
  }

  listOpportunities(limit = 50) {
    return this.db.prepare(`SELECT o.*, a.classification, a.rejection_reason, a.entry_price, a.stop_loss, a.target, a.net_rr, a.mfe_pct, a.mae_pct, a.explanation FROM opportunities o LEFT JOIN analyses a ON a.id = (SELECT id FROM analyses WHERE opportunity_id = o.id ORDER BY id DESC LIMIT 1) ORDER BY o.detect_time DESC LIMIT ?`).all(limit);
  }

  agents() {
    return this.db.prepare(`SELECT agent, status, summary, created_at FROM agent_runs ORDER BY id DESC LIMIT 20`).all();
  }

  recommendations() {
    return this.db.prepare(`SELECT * FROM recommendations ORDER BY id DESC`).all();
  }

  setRecommendationStatus(id: number, status: "approved" | "rejected"): boolean {
    const result = this.db.prepare(`UPDATE recommendations SET status = ? WHERE id = ?`).run(status, id);
    return result.changes > 0;
  }
}
