import { candleguardConfig, credentialsPresent } from "./config.js";
import { CandleguardStore } from "./store.js";
import { lastFinalizedSignal } from "./heikinAshi.js";
import { scanOnce, freshness } from "./scanner.js";
import { Cycle, entryAccepted, hedgeCrossed, hedgeIsVerified, markPriceSide } from "./strategy.js";
import { getBuildInfo } from "./build.js";

export class CandleguardEngine {
  state = "STOPPED";
  entriesEnabled = false;
  hedgeVerified = false;
  accountVerified = false;
  exchangeConnected = false;
  marketFresh = false;
  marketDataState = "STALE";
  fetchCount = 0;
  failureCount = 0;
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
  lastScanFailures: { symbol: string; reason: string; error?: string }[] = [];
  private lastScanLogKey = "";
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;
  private lastProcessed = new Map<string, number>();

  constructor(private store: CandleguardStore, private client?: { getCandles: (s: string) => Promise<any>; getPositions: () => Promise<any>; hedgeCapability: () => Promise<{ verified: boolean; reason: string }>; verifyAccount: () => Promise<{ ok: boolean; reason: string }> }) {}

  health() {
    return {
      process: "UP",
      engine: this.state,
      exchange: this.exchangeConnected ? "CONNECTED" : "DISCONNECTED",
      marketData: this.marketDataState,
      fetchCount: this.fetchCount,
      failureCount: this.failureCount,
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
      lastScanFailures: this.lastScanFailures,
      build: getBuildInfo(),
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
      this.entriesEnabled = this.accountVerified && this.reconciliation === "OK" && this.hedgeVerified && this.marketFresh && candleguardConfig.liveOrders;
      if (!this.accountVerified) this.lastError = "ACCOUNT_UNVERIFIED";
      else if (this.reconciliation !== "OK") this.lastError = this.lastError || "RECONCILIATION_REQUIRED";
      else if (!this.hedgeVerified) this.lastError = "HEDGE_MODE_UNVERIFIED_ENTRIES_BLOCKED";
      else if (!this.marketFresh) this.lastError = "MARKET_DATA_NOT_FRESH";
      else this.lastError = null;
      this.startScanner();
      return { ok: true, state: this.state, entriesEnabled: this.entriesEnabled };
    } catch (e: any) {
      this.state = "RECONCILIATION_REQUIRED";
      this.entriesEnabled = false;
      this.lastError = e.message;
      console.error(JSON.stringify({ evt: "candleguard_start_failed", error: e.message }));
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
      const nowSec = Math.floor(Date.now() / 1000);
      const scanned = await scanOnce({
        symbols,
        nowSec,
        lastProcessed: this.lastProcessed,
        maxActiveCycles: candleguardConfig.maxActiveCycles,
        activeCount: this.active ? 1 : 0,
        getCandles: (symbol) => this.client!.getCandles(symbol),
persist: (row) => this.store.persistSignal(row),
      });
      this.lastPollAt = new Date().toISOString();
      this.symbolsScanned = new Set(scanned.results.map((r) => r.symbol)).size;
      this.candlesEvaluated += scanned.results.filter((r) => r.evaluated).length;
      this.signalsGenerated += scanned.results.filter((r) => r.reason === "SIGNAL").length;
      this.signalsRejected += scanned.results.filter((r) => r.evaluated && r.reason !== "SIGNAL").length;
      this.fetchCount = scanned.retrieved;
      this.failureCount = scanned.failed;
      this.marketDataState = freshness({ retrieved: scanned.retrieved, failed: scanned.failed, noNew: scanned.noNew, latestFinalized: scanned.latestFinalized, nowSec });
      this.marketFresh = this.marketDataState === "FRESH";
      if (scanned.latestFinalized) this.lastCandleTs = new Date(scanned.latestFinalized * 1000).toISOString();
      this.lastScanFailures = scanned.results
        .filter((r) => r.retrieved === false)
        .slice(0, 5)
        .map((r) => ({ symbol: r.symbol, reason: r.reason, error: r.error }));
      if (scanned.failed && scanned.retrieved === 0) this.lastError = scanned.results.find((r) => r.error)?.error || "MARKET_DATA_FAILED";
      else if (!this.accountVerified) this.lastError = "ACCOUNT_UNVERIFIED";
      else if (!this.hedgeVerified) this.lastError = "HEDGE_MODE_UNVERIFIED_ENTRIES_BLOCKED";
      else if (!this.marketFresh) this.lastError = "MARKET_DATA_NOT_FRESH";
      else this.lastError = null;
      this.entriesEnabled = this.accountVerified && this.hedgeVerified && this.reconciliation === "OK" && this.marketFresh && candleguardConfig.liveOrders;
      const logKey = `${this.marketDataState}|${this.lastError}|${scanned.retrieved}|${scanned.failed}`;
      if (logKey !== this.lastScanLogKey) {
        this.lastScanLogKey = logKey;
        console.log(JSON.stringify({ evt: "candleguard_scan", marketData: this.marketDataState, retrieved: scanned.retrieved, failed: scanned.failed, noNew: scanned.noNew, lastError: this.lastError, failures: this.lastScanFailures }));
      }
    } catch (error: any) {
      this.entriesEnabled = false;
      this.marketFresh = false;
      this.marketDataState = "STALE";
      this.lastError = error?.message || "SCANNER_FAILED";
      console.error(JSON.stringify({ evt: "candleguard_scan_error", error: this.lastError }));
    } finally {
      this.scanning = false;
    }
  }

  stop() { this.entriesEnabled = false; this.scannerRunning = false; if (this.timer) clearInterval(this.timer); this.timer = null; this.state = this.active ? "RUNNING" : "STOPPED"; return { ok: true, state: this.state, managingActiveCycle: Boolean(this.active) }; }
  resume() { return this.start(); }
  forceStop() { this.entriesEnabled = false; this.state = "EMERGENCY"; this.reconciliation = "REQUIRED"; return { ok: true, state: this.state, note: "No live close is sent until hedge ownership is verified" }; }

  async recover() {
    const row = this.store.active() as any;
    const positions = await this.client?.getPositions();
    if (!Array.isArray(positions)) {
      this.reconciliation = "UNRESOLVED";
      this.entriesEnabled = false;
      this.lastError = "POSITIONS_UNAVAILABLE";
      return;
    }
    const exposure = [];
    for (const position of positions) {
      const raw = position?.size ?? position?.quantity;
      const size = Number(raw);
      if (raw === undefined || raw === null || raw === "" || !Number.isFinite(size)) {
        this.reconciliation = "UNRESOLVED";
        this.entriesEnabled = false;
        this.lastError = "POSITION_SIZE_INVALID";
        return;
      }
      if (size !== 0) exposure.push(position);
    }
    if (!row) {
      if (exposure.length) {
        this.reconciliation = "UNRESOLVED";
        this.entriesEnabled = false;
        this.lastError = "UNMANAGED_EXCHANGE_EXPOSURE";
        return;
      }
      this.reconciliation = "OK";
      return;
    }
    this.active = JSON.parse(row.payload);
    this.reconciliation = "UNRESOLVED";
    this.entriesEnabled = false;
    this.lastError = "OWNERSHIP_UNPROVEN_ENTRIES_BLOCKED";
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
