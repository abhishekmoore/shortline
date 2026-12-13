import express from "express";
import { CandleguardEngine } from "./engine.js";
import { CandleguardStore } from "./store.js";

// Clients only ever receive a fixed, safe error code. Details (SQL text, file paths, stack traces)
// are written to the server-side journal only, so unauthenticated callers learn nothing about the
// database, filesystem or runtime.
function logApiError(route: string, error: unknown) {
  const e = error as any;
  console.error(JSON.stringify({ evt: "candleguard_api_error", route, name: e?.name, code: e?.code, message: e?.message, stack: e?.stack }));
}

function sendError(res: express.Response, status: number, code: string) {
  res.set("Cache-Control", "no-store");
  // Deliberately no list/count keys: a failure must never look like "zero rows".
  res.status(status).json({ ok: false, error: code });
}

function sendArray(res: express.Response, route: string, key: string, load: () => any[]) {
  try {
    const rows = load();
    if (!Array.isArray(rows)) throw new Error(`${route}: store returned a non-array`);
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, [key]: rows, count: rows.length });
  } catch (error) {
    logApiError(route, error);
    sendError(res, 500, "DATABASE_ERROR");
  }
}

export function createCandleguardApp(engine: CandleguardEngine, store: CandleguardStore) {
  const app = express();
  app.use(express.json());
  const health = (_req: express.Request, res: express.Response) => res.json({ status: "ok", bot: "CANDLEGUARD", ...engine.health() });
  const signals = (_req: express.Request, res: express.Response) => sendArray(res, "signals", "signals", () => store.signals());
  const cycles = (_req: express.Request, res: express.Response) => {
    try {
      const rows = store.cycles();
      if (!Array.isArray(rows)) throw new Error("cycles: store returned a non-array");
      res.set("Cache-Control", "no-store");
      res.json({ ok: true, active: engine.active ?? null, cycles: rows, count: rows.length });
    } catch (error) {
      logApiError("cycles", error);
      sendError(res, 500, "DATABASE_ERROR");
    }
  };
  // Express 4 does not catch rejected promises from async handlers; without this a rejection would
  // become an unhandled rejection instead of a safe 500.
  const control = (route: string, action: () => unknown | Promise<unknown>) => async (_req: express.Request, res: express.Response) => {
    try {
      res.json(await action());
    } catch (error) {
      logApiError(route, error);
      sendError(res, 500, "INTERNAL_ERROR");
    }
  };
  for (const path of ["/health", "/candleguard/health", "/status", "/candleguard/status"]) app.get(path, health);
  for (const path of ["/signals", "/candleguard/signals"]) app.get(path, signals);
  for (const path of ["/cycles", "/candleguard/cycles"]) app.get(path, cycles);
  app.post("/candleguard/start", control("start", () => engine.start()));
  app.post("/candleguard/stop", control("stop", () => engine.stop()));
  app.post("/candleguard/resume", control("resume", () => engine.resume()));
  app.post("/candleguard/force-stop", control("force-stop", () => engine.forceStop()));
  // Express's default error handler prints the stack trace in HTML unless NODE_ENV=production.
  app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logApiError("request", error);
    const badBody = error?.type === "entity.parse.failed" || error?.status === 400;
    sendError(res, badBody ? 400 : 500, badBody ? "BAD_REQUEST" : "INTERNAL_ERROR");
  });
  return app;
}
