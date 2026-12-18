import express from "express";
import { IntelligenceGraph } from "./graph.js";
import { IntelligenceStore } from "./store.js";
import type { Candle } from "./types.js";

export function createIntelligenceApp(store = new IntelligenceStore()) {
  const app = express();
  const graph = new IntelligenceGraph(store);
  app.use(express.json({ limit: "2mb" }));

  app.get("/intelligence/health", (_req, res) => {
    res.json({ process: "UP", service: "shortline-intelligence", orders: false, trading: "read-only" });
  });

  app.get("/intelligence/overview", (_req, res) => res.json(store.overview()));
  app.get("/intelligence/opportunities", (req, res) => res.json(store.listOpportunities(Number(req.query.limit || 50))));
  app.get("/intelligence/agents", (_req, res) => res.json(store.agents()));
  app.get("/intelligence/recommendations", (_req, res) => res.json(store.recommendations()));

  app.post("/intelligence/analyze", (req, res) => {
    const body = req.body || {};
    const inputs = Array.isArray(body.inputs) ? body.inputs : [];
    if (!inputs.length) return res.status(400).json({ error: "inputs required" });
    const clean = inputs.map((item: { symbol?: string; candles?: Candle[]; scannerReason?: string }) => ({
      symbol: String(item.symbol || ""),
      candles: Array.isArray(item.candles) ? item.candles : [],
      scannerReason: item.scannerReason ?? null,
    })).filter((item: { symbol: string }) => item.symbol);
    if (!clean.length) return res.status(400).json({ error: "no valid inputs" });
    const result = graph.run(clean);
    res.json({ ok: true, ...result, note: "Analysis uses only candles supplied up to the reconstructed entry. No orders are placed." });
  });

  app.post("/intelligence/recommendations/:id/approve", (req, res) => {
    const ok = store.setRecommendationStatus(Number(req.params.id), "approved");
    if (!ok) return res.status(404).json({ error: "not found" });
    res.json({ ok: true, status: "approved", appliedToTrading: false });
  });

  return app;
}
