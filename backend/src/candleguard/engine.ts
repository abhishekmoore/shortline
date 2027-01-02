import { candleguardConfig, credentialsPresent } from "./config.js";
import { CandleguardStore } from "./store.js";
import { lastFinalizedSignal } from "./heikinAshi.js";
import { scanOnce, freshness } from "./scanner.js";
import { Cycle, entryAccepted, hedgeCrossed, hedgeIsVerified, markPriceSide } from "./strategy.js";
import { getBuildInfo } from "./build.js";
import { entryPermission, EntryDecision } from "./entryGate.js";
import { safeMessage } from "./safeError.js";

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
  private reconciliationError: string | null = null;
  private lastLogKey = "";
  private lastLogDegraded = false;
  private lastScanErrorLogged: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private scanning = false;
  private lastProcessed = new Map<string, number>();

  constructor(private store: CandleguardStore, private client?: { getCandles: (s: string) => Promise<any>; getPositions: () => Promise<any>; hedgeCapability: () => Promise<{ verified: boolean; reason: string }>; verifyAccount: () => Promise<{ ok: boolean; reason: string }> }) {}

  health() {
    const permission = this.canEnter();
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
      // Reported fail-closed: the stored flag AND a live re-evaluation of the gate must both agree.
      entriesEnabled: this.entriesEnabled && permission.allowed,
      liveOrders: candleguardConfig.liveOrders,
      credentialsAvailable: credentialsPresent(),
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      lastHeartbeat: this.lastHeartbeat,
      lastCandleTs: this.lastCandleTs,
      lastError: this.lastError,
      activeCycle: this.active,
      recovery: this.store.recoveryLedger(),
      scanner: this.scannerRunning ? "RUNNING" : "STOPPED",
      lastPollAt: this.lastPollAt,
      symbolsScanned: this.symbolsScanned,
      candlesEvaluated: this.candlesEvaluated,
      signalsGenerated: this.signalsGenerated,
      signalsRejected: this.signalsRejected,
      lastScanFailures: this.lastScanFailures,
      build: getBuildInfo(),
      entryBlockers: permission.blockers,
    };
  }

  // The one authoritative answer to "may a new entry be taken right now?". Evaluated from current
  // state every time it is asked; nothing else in this class may compute entry permission.
  canEnter(): EntryDecision {
    return entryPermission({
      state: this.state,
      scannerRunning: this.scannerRunning,
      accountVerified: this.accountVerified,
      hedgeVerified: this.hedgeVerified,
      reconciliation: this.reconciliation,
      marketFresh: this.marketFresh,
      marketDataState: this.marketDataState,
      lastPollAt: this.lastPollAt,
      latestCandleAt: this.lastCandleTs,
      nowMs: Date.now(),
      liveOrders: candleguardConfig.liveOrders,
    });
  }

  private applyEntryPermission(): EntryDecision {
    const permission = this.canEnter();
    this.entriesEnabled = permission.allowed;
    return permission;
  }

  // Maps the highest-priority blocker to the lastError code shown on /health. Live-order
  // configuration is deliberately not an error: it is reported separately as liveOrders.
  private blockerError(permission: EntryDecision): string | null {
    const has = (blocker: string) => (permission.blockers as string[]).includes(blocker);
    if (has("GATE_ERROR")) return "ENTRY_GATE_ERROR";
    if (has("ENGINE_NOT_RUNNING")) return this.lastError || "ENGINE_NOT_RUNNING";
    if (has("ACCOUNT_UNVERIFIED")) return "ACCOUNT_UNVERIFIED";
    if (has("RECONCILIATION_NOT_OK")) return this.reconciliationError || "RECONCILIATION_REQUIRED";
    if (has("HEDGE_MODE_UNVERIFIED")) return "HEDGE_MODE_UNVERIFIED_ENTRIES_BLOCKED";
    if (has("MARKET_DATA_NOT_FRESH")) return "MARKET_DATA_NOT_FRESH";
    return null;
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
    // Fail closed: nothing proven by an earlier run (or an earlier start attempt) is trusted. Every
    // requirement is re-proven below, so a failed or partial restart can never leave stale
    // "verified" flags that a still-running scanner would later act on.
    this.entriesEnabled = false;
    this.accountVerified = false;
    this.hedgeVerified = false;
    this.exchangeConnected = false;
    this.reconciliation = "REQUIRED";
    this.reconciliationError = null;
    this.marketFresh = false;
    this.marketDataState = "STALE";
    this.lastPollAt = null;
    try {
      const account = await this.client?.verifyAccount();
      this.accountVerified = account?.ok === true;
      if (!this.accountVerified) throw new Error(account?.reason || "ACCOUNT_UNVERIFIED");
      const hedge = await this.client?.hedgeCapability();
      this.hedgeVerified = hedge?.verified === true;
      this.exchangeConnected = true;
      await this.recover();
      this.state = "RUNNING";
      const permission = this.applyEntryPermission();
      this.lastError = this.blockerError(permission);
      this.startScanner();
      return { ok: true, state: this.state, entriesEnabled: this.entriesEnabled };
    } catch (e: any) {
      this.state = "RECONCILIATION_REQUIRED";
      this.entriesEnabled = false;
      this.lastError = safeMessage(e);
      console.error(JSON.stringify({ evt: "candleguard_start_failed", error: this.lastError }));
      return { ok: false, error: this.lastError };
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
      if (scanned.latestFinalized) this.lastCandleTs = new Date(scanned.latestFinalized * 1000).toISOString();
      const candleAgeMs = this.lastCandleTs ? Date.now() - Date.parse(this.lastCandleTs) : Infinity;
      this.marketFresh =
        (this.marketDataState === "FRESH" || this.marketDataState === "NO_NEW_CANDLE") &&
        Number.isFinite(candleAgeMs) &&
        candleAgeMs >= 0 &&
        candleAgeMs <= 120_000;
      this.lastScanFailures = scanned.results
        .filter((r) => r.retrieved === false)
        .slice(0, 5)
        .map((r) => ({ symbol: r.symbol, reason: r.reason, ...(r.error === undefined ? {} : { error: safeMessage(r.error) }) }));
      const permission = this.applyEntryPermission();
      if (scanned.failed && scanned.retrieved === 0) this.lastError = safeMessage(scanned.results.find((r) => r.error)?.error || "MARKET_DATA_FAILED");
      else this.lastError = this.blockerError(permission);
      this.lastScanErrorLogged = null;
      this.logScan(scanned, permission);
    } catch (error: any) {
      this.marketFresh = false;
      this.marketDataState = "STALE";
      this.lastError = error?.message ? safeMessage(error) : "SCANNER_FAILED";
      this.lastScanFailures = [{ symbol: "*", reason: "SCANNER_EXCEPTION", error: this.lastError }];
      this.applyEntryPermission();
      // Identical repeated failures are logged once; the next healthy scan logs the recovery.
      if (this.lastScanErrorLogged !== this.lastError) {
        this.lastScanErrorLogged = this.lastError;
        this.lastLogDegraded = true;
        this.lastLogKey = "";
        console.error(JSON.stringify({ evt: "candleguard_scan_error", error: this.lastError }));
      }
    } finally {
      this.scanning = false;
    }
  }

  // One structured journal line per state change (not per poll). FRESH <-> NO_NEW_CANDLE is normal
  // minute-to-minute behaviour and is not a change. Contains no credentials, headers or env values.
  private logScan(scanned: { retrieved: number; failed: number; noNew: number }, permission: EntryDecision) {
    const dataOk = this.marketDataState === "FRESH" || this.marketDataState === "NO_NEW_CANDLE";
    const degraded = scanned.failed > 0 || !dataOk;
    const signature = this.lastScanFailures.map((f) => `${f.symbol}:${f.reason}`).join(",");
    const persistentBlockers = permission.blockers.filter((b) => b !== "MARKET_DATA_NOT_FRESH");
    const key = [degraded ? "DEGRADED" : "OK", degraded ? this.lastError : "", signature, persistentBlockers.join(",")].join("|");
    if (key === this.lastLogKey) return;
    const recovered = this.lastLogDegraded && !degraded;
    this.lastLogKey = key;
    this.lastLogDegraded = degraded;
    console.log(JSON.stringify({
      evt: recovered ? "candleguard_scan_recovered" : "candleguard_scan_state",
      marketData: this.marketDataState,
      retrieved: scanned.retrieved,
      failed: scanned.failed,
      noNew: scanned.noNew,
      lastError: this.lastError,
      entriesAllowed: permission.allowed,
      blockers: permission.blockers,
      failures: this.lastScanFailures,
    }));
  }

  stop() { this.entriesEnabled = false; this.scannerRunning = false; if (this.timer) clearInterval(this.timer); this.timer = null; this.state = this.active ? "RUNNING" : "STOPPED"; return { ok: true, state: this.state, managingActiveCycle: Boolean(this.active) }; }
  resume() { return this.start(); }
  forceStop() { this.entriesEnabled = false; this.state = "EMERGENCY"; this.reconciliation = "REQUIRED"; return { ok: true, state: this.state, note: "No live close is sent until hedge ownership is verified" }; }

  private unresolved(code: string) {
    this.reconciliation = "UNRESOLVED";
    this.entriesEnabled = false;
    this.reconciliationError = code;
    this.lastError = code;
  }

  async recover() {
    const row = this.store.active() as any;
    const positions = await this.client?.getPositions();
    if (!Array.isArray(positions)) return this.unresolved("POSITIONS_UNAVAILABLE");
    const exposure = [];
    for (const position of positions) {
      const raw = position?.size ?? position?.quantity;
      const size = Number(raw);
      if (raw === undefined || raw === null || raw === "" || !Number.isFinite(size)) return this.unresolved("POSITION_SIZE_INVALID");
      if (size !== 0) exposure.push(position);
    }
    if (!row) {
      if (exposure.length) return this.unresolved("UNMANAGED_EXCHANGE_EXPOSURE");
      this.reconciliation = "OK";
      this.reconciliationError = null;
      return;
    }
    this.active = JSON.parse(row.payload);
    this.unresolved("OWNERSHIP_UNPROVEN_ENTRIES_BLOCKED");
  }

  evaluateSignal(symbol: string, candles: any[], nowSec: number) {
    const permission = this.canEnter();
    if (!permission.allowed) return { accepted: false, reason: "ENTRIES_BLOCKED", blockers: permission.blockers };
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
