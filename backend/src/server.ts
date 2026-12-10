import express from "express";
import cookieParser from "cookie-parser";
import rateLimit from "express-rate-limit";
import { config } from "./config.js";
import { logger } from "./logger.js";
import { Orchestrator } from "./orchestrator.js";
import { getAdminHash, verifyPassword, createSession, getSession, destroySession } from "./auth.js";
import { DeltaClient } from "./delta/client.js";
import { selectFuturesWallet } from "./delta/wallet.js";
import { PositionManager } from "./position/manager.js";
import { DatabaseManager } from "./db/schema.js";
import { getActivity } from "./activity.js";

const app = express();
app.set("trust proxy", 1);
app.use(express.json());
app.use(cookieParser());
app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 300 }));

const orchestrator = new Orchestrator();
const delta = new DeltaClient();
const db = new DatabaseManager();
const positions = new PositionManager(delta, db);

function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const sid = req.cookies?.sid;
  if (!sid || !getSession(sid)) return res.status(401).json({ error: "unauthorized" });
  next();
}

app.get("/health", (_req, res) => {
  res.json({ status: "ok", tradingMode: config.TRADING_MODE, uptime: process.uptime() });
});

app.post("/admin/login", async (req, res) => {
  const { username, password } = req.body || {};
  if (username !== config.ADMIN_USERNAME) return res.status(401).json({ error: "invalid_credentials" });
  const hash = await getAdminHash();
  if (!(await verifyPassword(password, hash))) return res.status(401).json({ error: "invalid_credentials" });

  const sid = createSession(username);
  const secureCookie = req.secure || req.headers["x-forwarded-proto"] === "https";
  res.cookie("sid", sid, { httpOnly: true, secure: secureCookie, sameSite: "strict", maxAge: 86400000 });
  res.json({ ok: true });
});

app.post("/admin/logout", (req, res) => {
  if (req.cookies?.sid) destroySession(req.cookies.sid);
  res.clearCookie("sid");
  res.json({ ok: true });
});

app.post("/admin/start", requireAuth, async (_req, res) => {
  const result = await orchestrator.start();
  res.status(result.ok ? 200 : 409).json(result);
});

app.post("/admin/pause", requireAuth, async (_req, res) => {
  const result = await orchestrator.pause();
  res.status(result.ok ? 200 : 409).json(result);
});

app.post("/admin/stop", requireAuth, async (_req, res) => {
  const result = await orchestrator.stop();
  res.json(result);
});

app.get("/admin/status", requireAuth, (_req, res) => {
  res.json(orchestrator.getStatus());
});

app.get("/admin/activity", requireAuth, (req, res) => {
  const limit = Math.min(100, parseInt(String(req.query.limit || "50"), 10) || 50);
  res.json({ events: getActivity(limit) });
});

app.get("/admin/candles/:symbol", requireAuth, async (req, res) => {
  try {
    const symbol = req.params.symbol;
    if (typeof symbol !== "string" || symbol.length === 0) {
      return res.status(400).json({ error: "invalid_symbol" });
    }
    const candles = await delta.getCandles(symbol, "15m");
    res.json(Array.isArray(candles) ? candles.slice(-120) : []);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/admin/wallet", requireAuth, async (_req, res) => {
  try {
    const balances = await delta.getWalletBalances();
    res.json(balances);
  } catch (e: any) {
    res.status(500).json({ error: e.message });
  }
});

app.get("/admin/account", requireAuth, async (_req, res) => {
  try {
    const balances = await delta.getWalletBalances();
    const wallet = selectFuturesWallet(balances);
    if (wallet.source === "missing") {
      return res.status(200).json({
        connected: true,
        refreshedAt: new Date().toISOString(),
        ...wallet,
        error: "USD futures wallet not found in exchange response",
      });
    }
    res.json({
      connected: true,
      refreshedAt: new Date().toISOString(),
      ...wallet,
      error: null,
    });
  } catch (e: any) {
    res.status(502).json({
      connected: false,
      refreshedAt: new Date().toISOString(),
      asset: "USD",
      balance: null,
      availableBalance: null,
      blockedMargin: null,
      orderMargin: null,
      positionMargin: null,
      commission: null,
      source: "missing",
      error: e.message || "Wallet request failed",
    });
  }
});

app.post("/admin/emergency-close", requireAuth, async (req, res) => {
  const { symbol, confirm } = req.body || {};
  if (confirm !== "CLOSE") {
    return res.status(400).json({ error: "confirmation_required", message: "Send { symbol, confirm: 'CLOSE' }" });
  }
  const result = await positions.emergencyClose(symbol);
  res.json(result);
});

app.listen(config.APP_PORT, () => {
  logger.info({ port: config.APP_PORT }, "SHORTLINE backend listening");
});
