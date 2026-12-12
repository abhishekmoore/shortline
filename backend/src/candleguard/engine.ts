import { candleguardConfig, credentialsPresent } from "./config.js";
import { CandleguardStore } from "./store.js";
import { lastFinalizedSignal } from "./heikinAshi.js";
import { scanOnce } from "./scanner.js";
import { Cycle, entryAccepted, hedgeCrossed, hedgeIsVerified, markPriceSide } from "./strategy.js";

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
  scannerRunning = false;
  symbolsScanned = 0;
  candlesEvaluated = 0;
  signalsGenerated = 0;
  signalsRejected = 0;
  lastPollAt: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;
  private lastProcessed = new Map<string, number>();

  constructor(private store: CandleguardStore, private client?: { getCandles: (s: string) => Promise<any>; getPositions: () => Promise<any>; hedgeCapability: () => Promise<{ verified: boolean; reason: string }>; verifyAccount: () => Promise<{ ok: boolean; reason: string }> }) {}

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
      liveOrders: candleguardConfig.liveOrders,
      credentialsAvailable: credentialsPresent(),
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      lastHeartbeat: this.lastHeartbeat,
      lastCandleTs: this.lastCandleTs,
      lastError: this.lastError,
      activeCycle: this.active,
      scanner: this.scannerRunning ? "RUNNING" : "STOPPED",
      lastPollAt: this.lastPollAt,
      symbolsScanned: this.symbolsScanned,
      candlesEvaluated: this.candlesEvaluated,
      signalsGenerated: this.signalsGenerated,
      signalsRejected: this.signalsRejected,
    };
  }

  async boot() {
    if (process.env.CANDLEGUARD_ENABLED === "false") {
      this.state = "DISABLED";
      this.entriesEnabled = false;
      return { ok: true, state: this.state };
    }
    if (!credentialsPresent()) {
      this.state = "IDLE_NO_CREDENTIALS";
      this.entriesEnabled = false;
      this.lastError = "CREDENTIALS_MISSING";
      return { ok: true, state: this.state };
    }
    return this.start();
  }

  async start() {
    if (process.env.CANDLEGUARD_ENABLED === "false") {
      this.state = "DISABLED";
      this.entriesEnabled = false;
      return { ok: false, error: "DISABLED" };
    }
    if (!credentialsPresent()) {
      this.state = "IDLE_NO_CREDENTIALS";
      this.entriesEnabled = false;
      this.lastError = "CREDENTIALS_MISSING";
      return { ok: false, error: this.lastError };
    }
    this.state = "STARTING";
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
      this.startScanner();
      return { ok: true, state: this.state, entriesEnabled: this.entriesEnabled };
    } catch (e: any) {
      this.state = "RECONCILIATION_REQUIRED";
      this.entriesEnabled = false;
      this.lastError = e.message;
      return { ok: false, error: e.message };
    }
  }

  startScanner() {
    if (this.timer) return;
    this.lastProcessed = this.store.processed();
    this.scannerRunning = true;
    this.timer = setInterval(() => { void this.scan(); }, 15000);
    void this.scan();
  }

  async scan() {
    if (this.scanning || !this.client || !this.scannerRunning) return;
    this.scanning = true;
    try {
      const symbols = candleguardConfig.allowedSymbols.filter((s) => !candleguardConfig.excluded.has(s));
      const results = await scanOnce({ symbols, nowSec: Math.floor(Date.now() / 1000), lastProcessed: this.lastProcessed, activeCycle: Boolean(this.active), getCandles: (symbol) => this.client!.getCandles(symbol) });
      this.lastPollAt = new Date().toISOString();
      this.symbolsScanned = results.length;
      this.candlesEvaluated += results.filter((r) => r.candleTime).length;
      this.marketFresh = results.some((r) => r.reason !== "MARKET_DATA_FAILED");
      const latest = results.map((r) => r.candleTime).filter(Boolean).sort().at(-1);
      if (latest) this.lastCandleTs = new Date(Number(latest) * 1000).toISOString();
      for (const result of results) {
        if (result.candleTime) this.store.markProcessed(result.symbol, result.candleTime);
        if (result.reason === "SIGNAL") this.signalsGenerated += 1;
        else this.signalsRejected += 1;
        if (result.direction) this.store.recordSignal({ symbol: result.symbol, direction: result.direction, referenceClose: result.referenceClose, bodyRatio: null, status: result.accepted ? "SIGNAL" : "REJECTED", reason: result.reason });
        if (result.reason === "MARKET_DATA_FAILED") this.lastError = result.error || result.reason;
      }
    } finally {
      this.scanning = false;
    }
  }

  stop() { this.entriesEnabled = false; this.scannerRunning = false; if (this.timer) clearInterval(this.timer); this.timer = null; this.state = this.active ? "RUNNING" : "STOPPED"; return { ok: true, state: this.state, managingActiveCycle: Boolean(this.active) }; }
  resume() { return this.start(); }
  forceStop() { this.entriesEnabled = false; this.state = "EMERGENCY"; this.reconciliation = "REQUIRED"; return { ok: true, state: this.state, note: "No live close is sent until hedge ownership is verified" }; }

  async recover() {
    const row = this.store.active() as any;
    if (!row) { this.reconciliation = "OK"; return; }
    this.active = JSON.parse(row.payload);
    const positions = await this.client?.getPositions();
    if (!Array.isArray(positions)) { this.reconciliation = "REQUIRED"; this.entriesEnabled = false; return; }
    this.reconciliation = "OK";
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
