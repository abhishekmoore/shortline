import express from "express";
import { CandleguardEngine } from "./engine.js";
import { CandleguardStore } from "./store.js";

function sendArray(res: express.Response, key: string, load: () => any[]) {
  try {
    const rows = load();
    res.json({ ok: true, [key]: Array.isArray(rows) ? rows : [], count: Array.isArray(rows) ? rows.length : 0 });
  } catch (error: any) {
    res.status(500).json({ ok: false, [key]: [], count: 0, error: error?.message || "QUERY_FAILED" });
  }
}

export function createCandleguardApp(engine: CandleguardEngine, store: CandleguardStore) {
  const app = express();
  app.use(express.json());
  const health = (_req: express.Request, res: express.Response) => res.json({ status: "ok", bot: "CANDLEGUARD", ...engine.health() });
  const signals = (_req: express.Request, res: express.Response) => sendArray(res, "signals", () => store.signals());
  const cycles = (_req: express.Request, res: express.Response) => {
    try {
      const rows = store.cycles();
      res.json({ ok: true, active: engine.active, cycles: rows, count: rows.length });
    } catch (error: any) {
      res.status(500).json({ ok: false, active: null, cycles: [], count: 0, error: error?.message || "QUERY_FAILED" });
    }
  };
  for (const prefix of ["", "/candleguard"]) {
    app.get(`${prefix}/health`, health);
    app.get(`${prefix}/status`, health);
    app.get(`${prefix}/signals`, signals);
    app.get(`${prefix}/cycles`, cycles);
  }
  app.post("/candleguard/start", async (_req, res) => res.json(await engine.start()));
  app.post("/candleguard/stop", (_req, res) => res.json(engine.stop()));
  app.post("/candleguard/resume", async (_req, res) => res.json(await engine.resume()));
  app.post("/candleguard/force-stop", (_req, res) => res.json(engine.forceStop()));
  return app;
}
