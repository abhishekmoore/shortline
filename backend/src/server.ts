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
  if (!sid || !getSession(sid, db)) return res.status(401).json({ error: "unauthorized" });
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

  const sid = createSession(username, db);
  const secureCookie = req.secure || req.headers["x-forwarded-proto"] === "https";
  res.cookie("sid", sid, {
    httpOnly: true,
    secure: secureCookie,
    sameSite: "lax",
    path: "/",
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
  res.json({ ok: true });
});

app.get("/admin/session", (req, res) => {
  const sid = req.cookies?.sid;
  const session = sid ? getSession(sid, db) : null;
  if (!session) return res.status(401).json({ ok: false });
  res.json({ ok: true, username: session.username });
});

app.post("/admin/logout", (req, res) => {
  if (req.cookies?.sid) destroySession(req.cookies.sid, db);
  res.clearCookie("sid", { path: "/" });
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

app.get("/admin/position", requireAuth, async (_req, res) => {
  try {
    const positions = await delta.getPositions();
    const open = positions.filter((p: any) => Math.abs(parseFloat(p.size || p.quantity || "0")) > 0);
    const orders = await delta.getOpenOrders();
    const syncedAt = new Date().toISOString();
    if (open.length === 0) {
      return res.json({ flat: true, syncedAt, position: null, protection: null });
    }
    const pos = open[0];
    const symbol = pos.product_symbol || pos.symbol;
    const productId = pos.product_id;
    const size = Math.abs(parseFloat(pos.size || pos.quantity || "0"));
    const related = orders.filter((o: any) => o.product_id === productId);
    const sl = related.find((o: any) => o.stop_order_type === "stop_loss_order" && o.reduce_only === "true");
    const tp = related.find((o: any) => o.stop_order_type === "take_profit_order" && o.reduce_only === "true");
    const slSize = sl ? Math.abs(parseFloat(sl.size || "0")) : 0;
    const tpSize = tp ? Math.abs(parseFloat(tp.size || "0")) : 0;
    let mark: number | null = null;
    try {
      const ticker = await delta.getTicker(symbol);
      mark = parseFloat(ticker?.mark_price || ticker?.close || ticker?.spot_price || "");
      if (!Number.isFinite(mark)) mark = null;
    } catch {
      mark = null;
    }
    res.json({
      flat: false,
      syncedAt,
      position: {
        symbol,
        side: "SHORT",
        size,
        entryPrice: parseFloat(pos.entry_price || "") || null,
        markPrice: Number.isFinite(parseFloat(pos.mark_price)) ? parseFloat(pos.mark_price) : mark,
        leverage: pos.leverage ?? null,
        margin: parseFloat(pos.margin || pos.position_margin || "") || null,
        unrealizedPnl: parseFloat(pos.unrealized_pnl || pos.unrealized_cashflow || "") || null,
        realizedPnl: parseFloat(pos.realized_pnl || pos.realized_cashflow || "") || null,
        liquidationPrice: parseFloat(pos.liquidation_price || "") || null,
        openedAt: pos.created_at || pos.updated_at || null,
      },
      protection: {
        stopLoss: sl ? { price: parseFloat(sl.stop_price || sl.limit_price || "") || null, status: sl.state || sl.status || "open", size: slSize, covers: slSize >= size } : null,
        takeProfit: tp ? { price: parseFloat(tp.stop_price || tp.limit_price || "") || null, status: tp.state || tp.status || "open", size: tpSize, covers: tpSize >= size } : null,
        verified: !!sl && !!tp && slSize >= size && tpSize >= size,
      },
    });
  } catch (e: any) {
    res.status(502).json({ flat: null, syncedAt: new Date().toISOString(), error: e.message || "position_sync_failed" });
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
