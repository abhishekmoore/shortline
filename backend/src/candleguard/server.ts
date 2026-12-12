import express from "express";
import rateLimit from "express-rate-limit";
import { CandleguardEngine } from "./engine.js";
import { CandleguardStore } from "./store.js";
import { authorize, login } from "./auth.js";

export function createCandleguardApp(engine: CandleguardEngine, store: CandleguardStore) {
  const app = express();
  app.use(express.json());
  app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 300 }));

  function requireAuth(mutating: boolean) {
    return (req: express.Request, res: express.Response, next: express.NextFunction) => {
      const token = req.header("x-candleguard-token") || "";
      const csrf = req.header("x-candleguard-csrf") || "";
      if (!authorize(token, csrf, mutating)) return res.status(401).json({ error: "unauthorized" });
      next();
    };
  }

  app.get("/health", (_req, res) => res.json({ status: "ok", bot: "CANDLEGUARD", engine: engine.state }));
  app.get("/candleguard/health", (_req, res) => res.json(engine.health()));
  app.post("/candleguard/login", (req, res) => {
    const session = login(String(req.body?.username || ""), String(req.body?.password || ""));
    if (!session) return res.status(401).json({ error: "invalid_credentials" });
    store.event("auth", "LOGIN", { username: req.body?.username });
    res.json({ ok: true, token: session.token, csrf: session.csrf });
  });
  app.get("/candleguard/status", requireAuth(false), (_req, res) => res.json(engine.health()));
  app.get("/candleguard/signals", requireAuth(false), (_req, res) => res.json({ signals: store.signals() }));
  app.get("/candleguard/cycles", requireAuth(false), (_req, res) => res.json({ active: engine.active, cycles: store.db.prepare(`SELECT * FROM cg_cycles ORDER BY updated_at DESC LIMIT 100`).all() }));
  app.post("/candleguard/start", requireAuth(true), async (req, res) => { store.event("control", "START", {}); res.json(await engine.start()); });
  app.post("/candleguard/stop", requireAuth(true), (req, res) => { store.event("control", "STOP", {}); res.json(engine.stop()); });
  app.post("/candleguard/resume", requireAuth(true), async (req, res) => { store.event("control", "RESUME", {}); res.json(await engine.resume()); });
  app.post("/candleguard/force-stop", requireAuth(true), (req, res) => {
    if (req.body?.confirm !== "FORCE_STOP") return res.status(400).json({ error: "confirmation_required" });
    store.event("control", "FORCE_STOP", {});
    res.json(engine.forceStop());
  });
  return app;
}
