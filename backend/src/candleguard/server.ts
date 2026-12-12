import express from "express";
import { CandleguardEngine } from "./engine.js";
import { CandleguardStore } from "./store.js";

export function createCandleguardApp(engine: CandleguardEngine, store: CandleguardStore) {
  const app = express();
  app.use(express.json());
  app.get("/health", (_req, res) => res.json({ status: "ok", bot: "CANDLEGUARD", ...engine.health() }));
  app.get("/candleguard/health", (_req, res) => res.json(engine.health()));
  app.get("/candleguard/status", (_req, res) => res.json(engine.health()));
  app.get("/candleguard/signals", (_req, res) => res.json({ signals: store.signals() }));
  app.get("/candleguard/cycles", (_req, res) => res.json({ active: engine.active, cycles: store.db.prepare(`SELECT * FROM cg_cycles ORDER BY updated_at DESC LIMIT 100`).all() }));
  app.post("/candleguard/start", async (_req, res) => res.json(await engine.start()));
  app.post("/candleguard/stop", (_req, res) => res.json(engine.stop()));
  app.post("/candleguard/resume", async (_req, res) => res.json(await engine.resume()));
  app.post("/candleguard/force-stop", (_req, res) => res.json(engine.forceStop()));
  return app;
}
