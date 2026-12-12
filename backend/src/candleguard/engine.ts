import { candleguardConfig, credentialsPresent, liveOrdersEnabled, liveOrdersFailClosed } from "./config.js";
import { scanSymbols } from "./scanner.js";
import { reconcileRecovery } from "./recovery.js";
import { CandleguardStore } from "./store.js";
import { lastFinalizedSignal } from "./heikinAshi.js";
import { Cycle, entryAccepted, hedgeCrossed, hedgeIsVerified, markPriceSide } from "./strategy.js";
import { applyFill, canOpenAnother, createCycle, manageCycle } from "./lifecycle.js";
import { submitOwnedOrder } from "./exchange.js";
import { isNextFinalizedCandle, sizeOrder, hedgeVerifiedLegs, confirmedLegs, existingExit, submitExitLeg, exposureFlat, exitClientId } from "./execution.js";
import { recordIntent, retryIsSafe, statusFromOrder, ownedByCycle, canMarkClosed, ownershipAvailable } from "./exit.js";
import { candleguardConfig as cfg } from "./config.js";

export class CandleguardEngine {
  state = "STOPPED";
  entriesEnabled = false;
  hedgeVerified = false;
  accountVerified = false;
  exchangeConnected = false;
  marketFresh = false;
  reconciliation = "REQUIRED";
  lastHeartbeat = new Date().toISOString();
  lastCandleTs: string | null = null;
  lastError: string | null = null;
  active: Cycle | null = null;
  startedAt = Date.now();
  private timer: NodeJS.Timeout | null = null;
  private lastProcessed = new Map<string, number>();
  private stopping = false;
  private ticking = false;
  private tickWait: Promise<void> | null = null;

  constructor(private store: CandleguardStore, private client?: { getCandles: (s: string) => Promise<any>; getPositions: () => Promise<any>; getOpenOrders?: () => Promise<any>; getTicker?: (s: string) => Promise<any>; placeOrder?: (b: Record<string, unknown>) => Promise<any>; getProducts?: () => Promise<any>; getOrder?: (id: string) => Promise<any>; hedgeCapability: () => Promise<{ verified: boolean; reason: string }>; verifyAccount: () => Promise<{ ok: boolean; reason: string }> }) {}

  health() {
    return {
      process: "UP",
      engine: this.state,
      exchange: this.exchangeConnected ? "CONNECTED" : "DISCONNECTED",
      marketData: this.marketFresh ? "FRESH" : "STALE",
      reconciliation: this.reconciliation,
      hedgeMode: this.hedgeVerified ? "VERIFIED" : "UNVERIFIED",
      account: this.accountVerified ? "VERIFIED" : "UNVERIFIED",
      entriesEnabled: this.entriesEnabled,
      liveOrders: liveOrdersEnabled(),
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      lastHeartbeat: this.lastHeartbeat,
      lastCandleTs: this.lastCandleTs,
      lastError: this.lastError,
      activeCycle: this.active,
    };
  }

  async start() {
    this.state = "STARTING";
    if (!credentialsPresent()) {
      this.state = "STOPPED";
      this.lastError = "CREDENTIALS_MISSING";
      return { ok: false, error: this.lastError };
    }
    try {
      const account = await this.client?.verifyAccount();
      this.accountVerified = Boolean(account?.ok);
      if (!this.accountVerified) throw new Error(account?.reason || "ACCOUNT_UNVERIFIED");
      const hedge = await this.client?.hedgeCapability();
      this.hedgeVerified = Boolean(hedge?.verified);
      this.exchangeConnected = true;
      await this.recover();
      this.state = "RUNNING";
      this.entriesEnabled = this.hedgeVerified && this.reconciliation === "OK" && candleguardConfig.liveOrders;
      this.lastError = this.hedgeVerified ? null : "HEDGE_MODE_UNVERIFIED_ENTRIES_BLOCKED";
      return { ok: true, state: this.state, entriesEnabled: this.entriesEnabled };
    } catch (e: any) {
      this.state = "RECONCILIATION_REQUIRED";
      this.entriesEnabled = false;
      this.lastError = e.message;
      return { ok: false, error: e.message };
    }
  }

  stop() { this.entriesEnabled = false; this.state = this.active ? "RUNNING" : "STOPPED"; return { ok: true, state: this.state, managingActiveCycle: Boolean(this.active) }; }
  resume() { return this.start(); }
  forceStop() { this.entriesEnabled = false; this.state = "EMERGENCY"; this.reconciliation = "REQUIRED"; return { ok: true, state: this.state, note: "No live close is sent until hedge ownership is verified" }; }

async boot() {
    const gate = liveOrdersFailClosed();
    if (!gate.ok) {
      this.state = "STOPPED";
      this.entriesEnabled = false;
      this.lastError = gate.reason;
      return { ok: false, error: gate.reason };
    }
    const started = await this.start();
    this.startLoop();
    return started;
  }

  startLoop() {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, 15000);
    void this.tick();
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    this.tickWait = this.runTick().finally(() => { this.ticking = false; this.tickWait = null; });
    await this.tickWait;
  }

  async runTick() {
    this.lastHeartbeat = new Date().toISOString();
    if (this.stopping || !this.client) return;
    if (!this.lastProcessed.size) this.lastProcessed = this.store.processed();
    if (this.active && this.active.state !== "CLOSED") {
      const ticker = await this.client.getTicker?.(this.active.symbol);
      const price = Number(ticker?.mark_price || ticker?.close || ticker?.price);
      const positions = await this.client.getPositions();
      const candles = await this.client.getCandles(this.active.symbol);
      const nextFinalized = isNextFinalizedCandle(this.active.signalTime || 0, candles, Math.floor(Date.now() / 1000));
      if (!Number.isFinite(price) || !Array.isArray(positions) || !Array.isArray(candles)) {
        this.reconciliation = "REQUIRED";
        this.entriesEnabled = false;
        this.lastError = "ACTIVE_CYCLE_DATA_UNCERTAIN";
        return;
      }
      const normalized = positions.map((p: any) => ({ symbol: p.symbol, side: String(p.side || "").toUpperCase(), size: Number(p.size ?? p.quantity) }));
      this.active = manageCycle(this.active, price, normalized, nextFinalized);
      if (this.active.state === "HEDGE_PENDING" && this.hedgeVerified && liveOrdersEnabled()) {
        const hedge = await submitOwnedOrder(this.client, { client_order_id: `${this.active.id}-hedge`, symbol: this.active.symbol, side: this.active.direction === "LONG" ? "sell" : "buy", size: this.active.entryQty });
        if (hedge.submitted) this.active.hedgeOrderId = hedge.order && hedge.order.id ? String(hedge.order.id) : null;
      }
      if (hedgeVerifiedLegs(this.active.entryQty || 0, normalized, this.active.symbol)) this.active.state = "HEDGED";
      if ((this.active.state === "OPEN" || this.active.state === "HEDGED" || this.active.state === "EXITING") && nextFinalized && this.active.exitTriggerCandle !== (this.active.signalTime || 0) + 60) {
        this.active.state = "EXITING";
        this.active.exitTriggerCandle = (this.active.signalTime || 0) + 60;
        this.active.exitIntents = this.active.exitIntents || [];
        const owned = positions.filter((p: any) => ownedByCycle(p, this.active!));
        for (const leg of confirmedLegs(this.active.symbol, owned)) {
          if (this.active.exitIntents.some((intent: any) => intent.side === leg.side && intent.triggerCandle === this.active!.exitTriggerCandle)) continue;
          const intent = recordIntent(this.active.id, leg.side, leg.remaining, this.active.exitTriggerCandle);
          this.active.exitIntents.push(intent);
          this.store.saveCycle(this.active);
          const orders = await this.client.getOpenOrders?.() || [];
          if (existingExit(orders, intent.clientOrderId)) { intent.status = "EXIT_SUBMITTED"; continue; }
          intent.status = "EXIT_SUBMITTING";
          this.store.saveCycle(this.active);
          if (this.hedgeVerified && liveOrdersEnabled()) {
            const submitted = await submitExitLeg(this.client, this.active.id, leg);
            intent.status = submitted.submitted ? "EXIT_SUBMITTED" : "EXIT_INTENT_RECORDED";
          }
        }
        const ordersByClientId: Record<string, any> = {};
        for (const intent of this.active.exitIntents || []) {
          const order = await this.client.getOrder?.(intent.clientOrderId);
          ordersByClientId[intent.clientOrderId] = order || null;
          intent.status = statusFromOrder(order || null);
          if (intent.status === "EXIT_PARTIAL" || intent.status === "EXIT_REJECTED") {
            const retry = retryIsSafe(intent, order || null);
            if (retry.safe) {
              const next = recordIntent(this.active.id, intent.side, Math.max(0, intent.remaining - Number(order?.size || 0) + Number(order?.unfilled_size || 0)), this.active.exitTriggerCandle, (intent.attempt || 0) + 1);
              next.status = "EXIT_INTENT_RECORDED";
              this.active.exitIntents.push(next);
            }
          }
        }
        const expected = Array.from(new Set((this.active.exitIntents || []).map((intent: any) => intent.side)));
        const closed = canMarkClosed({ expectedLegs: expected, intents: this.active.exitIntents || [], ordersByClientId });
        if (closed.ok) this.active.state = "CLOSED";
        else if (!positions.every((p: any) => !p || ownershipAvailable(p) || p.symbol !== this.active!.symbol)) {
          this.reconciliation = "REQUIRED";
          this.lastError = "POSITION_OWNERSHIP_METADATA_MISSING";
        }
      }
      this.store.saveCycle(this.active);
      return;
    }
    const results = await scanSymbols({
      symbols: candleguardConfig.allowedSymbols.filter((s) => !candleguardConfig.excluded.has(s)),
      nowSec: Math.floor(Date.now() / 1000),
      activeCycle: Boolean(this.active && this.active.state !== "CLOSED"),
      lastProcessed: this.lastProcessed,
      getCandles: (symbol) => this.client!.getCandles(symbol),
      delayMs: 250,
    });
    this.marketFresh = results.some((r) => r.reason !== "MARKET_DATA_FAILED");
    this.lastCandleTs = new Date().toISOString();
    for (const result of results) {
      if (result.candleTime) this.store.markProcessed(result.symbol, result.candleTime);
      this.store.recordScan(result.symbol, result.reason);
    }
    const accepted = results.find((r) => r.accepted);
    if (!accepted || !canOpenAnother(this.active)) return;
    this.store.recordSignal({ symbol: accepted.symbol, direction: accepted.direction, referenceClose: accepted.referenceClose, bodyRatio: null, status: this.entriesEnabled ? "ELIGIBLE" : "BLOCKED", reason: this.lastError });
    if (!this.entriesEnabled || !liveOrdersEnabled()) return;
    const cycle = createCycle({ symbol: accepted.symbol, direction: accepted.direction!, referenceClose: accepted.referenceClose!, signalTime: accepted.candleTime! });
    const product = (await this.client.getProducts?.())?.find?.((item: any) => item.symbol === accepted.symbol);
    const sized = sizeOrder(product, cfg.maxMarginUsd, cfg.leverage, accepted.referenceClose!);
    if (!sized.ok || !sized.quantity) { this.lastError = sized.reason || "SIZE_INVALID"; return; }
    this.active = cycle;
    this.store.saveCycle(cycle);
    const submitted = await submitOwnedOrder(this.client, { client_order_id: cycle.id, symbol: cycle.symbol, side: cycle.direction === "LONG" ? "buy" : "sell", size: sized.quantity });
    if (!submitted.submitted) return;
  }

  async shutdown() {
    this.stopping = true;
    this.entriesEnabled = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.tickWait) await this.tickWait;
    this.state = "STOPPED";
  }

  async recover() {
    const row = this.store.active() as any;
    let positions: unknown = null;
    let orders: unknown = null;
    try {
      positions = await this.client?.getPositions();
      orders = await this.client?.getOpenOrders?.();
    } catch {
      this.reconciliation = "REQUIRED";
      this.entriesEnabled = false;
      this.lastError = "EXCHANGE_RECONCILE_FAILED";
      return;
    }
    const result = reconcileRecovery({ dbCycle: row ? { id: row.id, symbol: row.symbol } : null, positions, orders });
    this.reconciliation = result.ok ? "OK" : "REQUIRED";
    if (!result.ok) {
      this.entriesEnabled = false;
      this.lastError = result.reason;
    }
    if (row) this.active = JSON.parse(row.payload);
  }

  evaluateSignal(symbol: string, candles: any[], nowSec: number) {
    if (this.active) return { accepted: false, reason: "ACTIVE_CYCLE_EXISTS" };
    const signal = lastFinalizedSignal(candles, nowSec);
    if (!signal || signal.signal.direction === "SKIP") return { accepted: false, reason: "NO_SIGNAL" };
    this.store.recordSignal({ symbol, direction: signal.signal.direction, referenceClose: signal.referenceClose, bodyRatio: signal.signal.bodyRatio, status: "SEEN", reason: null });
    return { accepted: true, direction: signal.signal.direction, referenceClose: signal.referenceClose };
  }

  onFill(cycle: Cycle, fill: number, qty: number) {
    if (!entryAccepted(cycle.direction, fill, cycle.referenceClose)) return { ...cycle, state: "CLOSED" as const, reason: "ENTRY_NOT_BEYOND_REFERENCE" };
    return { ...cycle, state: "OPEN" as const, entryPrice: fill, entryQty: qty };
  }

  onPrice(cycle: Cycle, price: number, positions: { side: string; size: number }[]) {
    markPriceSide(cycle, price);
    if (hedgeCrossed(cycle, price)) {
      const check = hedgeIsVerified(cycle.entryQty || 0, cycle.entryQty || 0, positions);
      return check.ok ? { ...cycle, state: "HEDGED" as const } : { ...cycle, state: "HEDGE_PENDING" as const, reason: check.reason };
    }
    return cycle;
  }
}
