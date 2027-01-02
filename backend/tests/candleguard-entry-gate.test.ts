import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { entryPermission, EntryGateInput, MAX_SCAN_AGE_MS, MAX_CANDLE_AGE_MS } from "../src/candleguard/entryGate.js";
import { CandleguardClient } from "../src/candleguard/client.js";
import { CandleguardEngine } from "../src/candleguard/engine.js";
import { createCandleguardApp } from "../src/candleguard/server.js";
import { candleguardConfig } from "../src/candleguard/config.js";
import { advance, freshCandles, makeClient, nowSec, setupHarness, settle, verifiedHedge } from "./helpers/cgHarness.js";

const NOW = Date.parse("2026-12-13T10:00:30.000Z");
const good: EntryGateInput = {
  state: "RUNNING",
  scannerRunning: true,
  accountVerified: true,
  hedgeVerified: true,
  reconciliation: "OK",
  marketFresh: true,
  marketDataState: "FRESH",
  lastPollAt: new Date(NOW - 5_000).toISOString(),
  latestCandleAt: new Date(NOW - 30_000).toISOString(),
  nowMs: NOW,
  liveOrders: true,
};

describe("entryPermission (the single authoritative gate)", () => {
  it("allows entries only when every requirement is proven", () => {
    expect(entryPermission(good)).toEqual({ allowed: true, blockers: [] });
  });

  it.each([
    ["engine stopped", { state: "STOPPED" }, "ENGINE_NOT_RUNNING"],
    ["engine starting", { state: "STARTING" }, "ENGINE_NOT_RUNNING"],
    ["engine emergency", { state: "EMERGENCY" }, "ENGINE_NOT_RUNNING"],
    ["failed (re)start", { state: "RECONCILIATION_REQUIRED" }, "ENGINE_NOT_RUNNING"],
    ["scanner stopped", { scannerRunning: false }, "SCANNER_NOT_RUNNING"],
    ["account unverified", { accountVerified: false }, "ACCOUNT_UNVERIFIED"],
    ["reconciliation required", { reconciliation: "REQUIRED" }, "RECONCILIATION_NOT_OK"],
    ["reconciliation unresolved", { reconciliation: "UNRESOLVED" }, "RECONCILIATION_NOT_OK"],
    ["hedge unverified", { hedgeVerified: false }, "HEDGE_MODE_UNVERIFIED"],
    ["market flag false", { marketFresh: false }, "MARKET_DATA_NOT_FRESH"],
    ["market stale", { marketDataState: "STALE" }, "MARKET_DATA_NOT_FRESH"],
    ["market partial", { marketDataState: "PARTIAL" }, "MARKET_DATA_NOT_FRESH"],
    ["no new candle without freshness flag", { marketDataState: "NO_NEW_CANDLE", marketFresh: false }, "MARKET_DATA_NOT_FRESH"],
    ["never scanned", { lastPollAt: null }, "SCAN_NOT_RECENT"],
    ["unparseable poll time", { lastPollAt: "garbage" }, "SCAN_NOT_RECENT"],
    ["missing finalized candle timestamp", { latestCandleAt: null }, "MARKET_DATA_NOT_FRESH"],
    ["scan too old", { lastPollAt: new Date(NOW - MAX_SCAN_AGE_MS - 1).toISOString() }, "SCAN_NOT_RECENT"],
    ["scan timestamp in the future", { lastPollAt: new Date(NOW + 1_000).toISOString() }, "SCAN_NOT_RECENT"],
    ["live orders disabled", { liveOrders: false }, "LIVE_ORDERS_DISABLED"],
  ])("blocks when %s", (_name, override, blocker) => {
    expect(entryPermission({ ...good, ...override } as EntryGateInput)).toEqual({ allowed: false, blockers: [blocker] });
  });

  it("allows NO_NEW_CANDLE when the latest finalized candle is still within the freshness window", () => {
    expect(entryPermission({ ...good, marketDataState: "NO_NEW_CANDLE" })).toEqual({ allowed: true, blockers: [] });
  });

  it.each([
    ["older than the candle freshness limit", new Date(NOW - MAX_CANDLE_AGE_MS - 1).toISOString()],
    ["future-dated", new Date(NOW + 1_000).toISOString()],
    ["invalid", "not-a-date"],
  ])("blocks NO_NEW_CANDLE when its latest candle is %s", (_name, latestCandleAt) => {
    expect(entryPermission({ ...good, marketDataState: "NO_NEW_CANDLE", latestCandleAt })).toEqual({
      allowed: false,
      blockers: ["MARKET_DATA_NOT_FRESH"],
    });
  });

  it("treats the candle-age limit as inclusive", () => {
    expect(entryPermission({ ...good, marketDataState: "NO_NEW_CANDLE", latestCandleAt: new Date(NOW - MAX_CANDLE_AGE_MS).toISOString() }).allowed).toBe(true);
    expect(entryPermission({ ...good, marketDataState: "NO_NEW_CANDLE", latestCandleAt: new Date(NOW - MAX_CANDLE_AGE_MS - 1).toISOString() }).allowed).toBe(false);
  });

  it("treats the scan-age limit as inclusive", () => {
    expect(entryPermission({ ...good, lastPollAt: new Date(NOW - MAX_SCAN_AGE_MS).toISOString() }).allowed).toBe(true);
    expect(entryPermission({ ...good, lastPollAt: new Date(NOW - MAX_SCAN_AGE_MS - 1).toISOString() }).allowed).toBe(false);
  });

  it("fails closed on missing, null or mistyped values", () => {
    for (const key of Object.keys(good) as (keyof EntryGateInput)[]) {
      for (const bad of [undefined, null, "true", 1, {}, NaN]) {
        const decision = entryPermission({ ...good, [key]: bad } as EntryGateInput);
        expect(decision.allowed, `${key}=${String(bad)}`).toBe(false);
        expect(decision.blockers.length, `${key}=${String(bad)}`).toBeGreaterThan(0);
      }
    }
  });

  it("fails closed if evaluating the gate itself throws", () => {
    const hostile = { ...good } as any;
    Object.defineProperty(hostile, "accountVerified", { get() { throw new Error("boom"); } });
    expect(entryPermission(hostile)).toEqual({ allowed: false, blockers: ["GATE_ERROR"] });
  });
});

describe("CANDLEGUARD engine entry paths", () => {
  const h = setupHarness();

  // Gate-logic positive control: every requirement is satisfied by explicit test doubles. This proves
  // the gate CAN open when (and only when) its inputs say so; it does not claim anything about the
  // real exchange, whose hedge capability is asserted to be unverifiable below.
  function allGoodClient(over: Parameters<typeof makeClient>[0] = {}) {
    return makeClient({ hedgeCapability: verifiedHedge, getCandles: async () => freshCandles(), ...over });
  }
  async function runningEngine(over: Parameters<typeof makeClient>[0] = {}) {
    candleguardConfig.liveOrders = true;
    const made = h.newEngine(allGoodClient(over));
    await h.startAndSettle(made.engine);
    return made;
  }
  async function nextScan(engine: CandleguardEngine, seconds = 60) {
    advance(seconds);
    await engine.scan();
  }

  it("positive control: a fully verified engine with fresh data opens the gate", async () => {
    const { engine } = await runningEngine();
    expect(engine.entriesEnabled).toBe(true);
    expect(engine.canEnter()).toEqual({ allowed: true, blockers: [] });
    expect((engine.health() as any).entriesEnabled).toBe(true);
    expect(engine.lastError).toBeNull();
  });

  it("start() never enables entries by itself: market data must be proven by a scan", async () => {
    candleguardConfig.liveOrders = true;
    const { engine } = h.newEngine(allGoodClient());
    const result = await engine.start();
    expect(result).toEqual({ ok: true, state: "RUNNING", entriesEnabled: false });
    await settle(engine);
  });

  it("blocks and reports the exact blocker when live orders are not permitted", async () => {
    const { engine } = h.newEngine(allGoodClient());
    await h.startAndSettle(engine);
    expect(candleguardConfig.liveOrders).toBe(false);
    expect(engine.entriesEnabled).toBe(false);
    expect(engine.canEnter().blockers).toEqual(["LIVE_ORDERS_DISABLED"]);
    expect(engine.lastError).toBeNull();
    candleguardConfig.liveOrders = true;
    await nextScan(engine);
    expect(engine.entriesEnabled).toBe(true);
  });

  describe("account verification", () => {
    it("unverified account blocks everything, never starts the scanner, then a successful verification still has to be proven by a scan", async () => {
      candleguardConfig.liveOrders = true;
      let accountOk = false;
      let candleCalls = 0;
      const { engine } = h.newEngine(allGoodClient({
        verifyAccount: async () => (accountOk ? { ok: true, reason: "TEST_DOUBLE_ACCOUNT" } : { ok: false, reason: "ACCOUNT_IDENTITY_MISMATCH" }),
        getCandles: async () => { candleCalls += 1; return freshCandles(); },
      }));
      const failed = await engine.start();
      expect(failed).toEqual({ ok: false, error: "ACCOUNT_IDENTITY_MISMATCH" });
      expect(engine.state).toBe("RECONCILIATION_REQUIRED");
      expect(engine.scannerRunning).toBe(false);
      expect(engine.entriesEnabled).toBe(false);
      expect((engine.health() as any).account).toBe("UNVERIFIED");
      expect(engine.canEnter().blockers).toEqual(expect.arrayContaining(["ENGINE_NOT_RUNNING", "ACCOUNT_UNVERIFIED"]));
      expect(candleCalls).toBe(0);

      accountOk = true;
      const resumed = await engine.resume();
      expect(resumed.ok).toBe(true);
      expect((resumed as any).entriesEnabled).toBe(false); // not yet: no fresh scan
      await settle(engine);
      expect(engine.entriesEnabled).toBe(true);
    });

    it("a verifyAccount exception fails closed", async () => {
      candleguardConfig.liveOrders = true;
      const { engine } = h.newEngine(allGoodClient({ verifyAccount: async () => { throw new Error("DELTA_PROFILE_503"); } }));
      expect(await engine.start()).toEqual({ ok: false, error: "DELTA_PROFILE_503" });
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.accountVerified).toBe(false);
      expect(engine.scannerRunning).toBe(false);
    });

    it("a malformed verification answer (not exactly ok:true) fails closed", async () => {
      candleguardConfig.liveOrders = true;
      const { engine } = h.newEngine(allGoodClient({ verifyAccount: async () => ({ ok: "yes" as any, reason: "x" }) }));
      expect((await engine.start()).ok).toBe(false);
      expect(engine.accountVerified).toBe(false);
      expect(engine.entriesEnabled).toBe(false);
    });

    it("REGRESSION: a failed re-verification must not leave stale 'verified' flags that a still-running scanner re-enables", async () => {
      const { engine } = await runningEngine();
      expect(engine.entriesEnabled).toBe(true);
      // The account can no longer be verified (network error, key revoked, wrong subaccount ...).
      (engine as any).client.verifyAccount = async () => { throw new Error("verify exploded"); };
      const resumed = await engine.resume();
      expect(resumed).toEqual({ ok: false, error: "verify exploded" });
      expect(engine.accountVerified).toBe(false);
      expect(engine.hedgeVerified).toBe(false);
      expect(engine.reconciliation).toBe("REQUIRED");
      expect(engine.entriesEnabled).toBe(false);
      // The scan timer from the earlier successful start is still alive: it must not re-open the gate.
      expect(engine.scannerRunning).toBe(true);
      await nextScan(engine);
      expect(engine.marketDataState).toBe("FRESH");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.canEnter().blockers).toEqual(expect.arrayContaining(["ENGINE_NOT_RUNNING", "ACCOUNT_UNVERIFIED", "RECONCILIATION_NOT_OK", "HEDGE_MODE_UNVERIFIED"]));
      expect(engine.lastError).toBe("verify exploded");
    });

    it("REGRESSION: stop() then resume() must not reuse market freshness from before the stop", async () => {
      const { engine } = await runningEngine();
      engine.stop();
      advance(3600);
      const resumed = await engine.resume();
      // Everything else is verified again, but the hour-old freshness from before the stop must not count.
      expect((resumed as any).entriesEnabled).toBe(false);
      await settle(engine);
    });
  });

  describe("hedge mode", () => {
    it("unverified hedge mode blocks entries and is reported", async () => {
      candleguardConfig.liveOrders = true;
      const { engine } = h.newEngine(allGoodClient({ hedgeCapability: async () => ({ verified: false, reason: "HEDGE_MODE_UNVERIFIED" }) }));
      await h.startAndSettle(engine);
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.canEnter().blockers).toEqual(["HEDGE_MODE_UNVERIFIED"]);
      expect(engine.lastError).toBe("HEDGE_MODE_UNVERIFIED_ENTRIES_BLOCKED");
      expect((engine.health() as any).hedgeMode).toBe("UNVERIFIED");
    });

    it("a hedgeCapability exception fails closed", async () => {
      candleguardConfig.liveOrders = true;
      const { engine } = h.newEngine(allGoodClient({ hedgeCapability: async () => { throw new Error("hedge probe failed"); } }));
      expect(await engine.start()).toEqual({ ok: false, error: "hedge probe failed" });
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.scannerRunning).toBe(false);
    });

    it("only an exact verified:true counts", async () => {
      candleguardConfig.liveOrders = true;
      const { engine } = h.newEngine(allGoodClient({ hedgeCapability: async () => ({ verified: "true" as any, reason: "x" }) }));
      await h.startAndSettle(engine);
      expect(engine.hedgeVerified).toBe(false);
      expect(engine.entriesEnabled).toBe(false);
    });
  });

  describe("recovery and reconciliation", () => {
    const cases: [string, Parameters<typeof makeClient>[0], string][] = [
      ["positions unavailable", { getPositions: async () => undefined as any }, "POSITIONS_UNAVAILABLE"],
      ["invalid position size", { getPositions: async () => [{ symbol: "SOLUSD", size: "n/a" }] }, "POSITION_SIZE_INVALID"],
      ["unmanaged exchange exposure", { getPositions: async () => [{ symbol: "SOLUSD", size: -2 }] }, "UNMANAGED_EXCHANGE_EXPOSURE"],
    ];
    it.each(cases)("%s keeps entries blocked and keeps its specific error across later scans", async (_name, over, code) => {
      const { engine } = await runningEngine(over);
      expect(engine.reconciliation).toBe("UNRESOLVED");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.lastError).toBe(code);
      await nextScan(engine);
      await nextScan(engine);
      expect(engine.marketDataState).toBe("FRESH");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.lastError).toBe(code); // previously the scan overwrote this with null
      expect(engine.canEnter().blockers).toEqual(["RECONCILIATION_NOT_OK"]);
    });

    it("an active local cycle with unproven exchange ownership keeps entries blocked", async () => {
      candleguardConfig.liveOrders = true;
      const { engine, store } = h.newEngine(allGoodClient());
      store.saveCycle({ id: "cg-1", symbol: "SOLUSD", direction: "LONG", referenceClose: 1, state: "OPEN", entryPrice: 1, entryQty: 1, hedgePrice: null, hedgeQty: null, payload: JSON.stringify({ id: "cg-1", symbol: "SOLUSD", state: "OPEN" }) });
      await h.startAndSettle(engine);
      expect(engine.reconciliation).toBe("UNRESOLVED");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.lastError).toBe("OWNERSHIP_UNPROVEN_ENTRIES_BLOCKED");
      await nextScan(engine);
      expect(engine.entriesEnabled).toBe(false);
    });

    it("recovery that later succeeds still requires a fresh scan before entries open", async () => {
      candleguardConfig.liveOrders = true;
      let exposure: any[] | undefined = [{ symbol: "SOLUSD", size: 1 }];
      const { engine } = h.newEngine(allGoodClient({ getPositions: async () => exposure as any }));
      await h.startAndSettle(engine);
      expect(engine.reconciliation).toBe("UNRESOLVED");
      exposure = [];
      const resumed = await engine.resume();
      expect(engine.reconciliation).toBe("OK");
      expect((resumed as any).entriesEnabled).toBe(false);
      // The scan timer from the first start is still alive, so resume() does not poll immediately:
      // entries stay closed until the next scan proves fresh data.
      expect(engine.entriesEnabled).toBe(false);
      await nextScan(engine);
      expect(engine.entriesEnabled).toBe(true);
    });

    it("a direct recover() call can never enable entries", async () => {
      candleguardConfig.liveOrders = true;
      const { engine } = h.newEngine(allGoodClient());
      engine.accountVerified = true;
      engine.hedgeVerified = true;
      await engine.recover();
      expect(engine.reconciliation).toBe("OK");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.canEnter().allowed).toBe(false);
    });
  });

  describe("market data", () => {
    it("stale candles keep entries blocked even when everything else is satisfied", async () => {
      const { engine } = await runningEngine({ getCandles: async () => freshCandles(nowSec() - 600) });
      expect(engine.marketDataState).toBe("STALE");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.lastError).toBe("MARKET_DATA_NOT_FRESH");
    });

    it("partial candle-fetch failures block entries, are reported exactly, and clear on the next clean scan", async () => {
      // CANDLEGUARD is hard-locked to SOLUSD; a failed only-symbol fetch is STALE, not PARTIAL.
      const failing = new Set(["SOLUSD"]);
      const { engine } = await runningEngine({
        getCandles: async (symbol: string) => { if (failing.has(symbol)) throw new Error(`DELTA_CANDLES_503`); return freshCandles(); },
      });
      expect(engine.marketDataState).toBe("STALE");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.failureCount).toBe(1);
      expect(engine.lastScanFailures.map((f) => f.symbol)).toEqual(["SOLUSD"]);
      expect(engine.lastScanFailures.every((f) => f.reason === "MARKET_DATA_FAILED" && f.error === "DELTA_CANDLES_503")).toBe(true);
      failing.clear();
      await nextScan(engine);
      expect(engine.marketDataState).toBe("FRESH");
      expect(engine.lastScanFailures).toEqual([]);
      expect(engine.failureCount).toBe(0);
      expect(engine.entriesEnabled).toBe(true);
    });

    it("scanner failure then recovery: entries close immediately, and reopen only after a clean scan with a new candle", async () => {
      let broken = false;
      const { engine } = await runningEngine({ getCandles: async () => { if (broken) throw new Error("DELTA_CANDLES_503"); return freshCandles(); } });
      expect(engine.entriesEnabled).toBe(true);
      broken = true;
      await nextScan(engine);
      expect(engine.marketDataState).toBe("STALE");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.failureCount).toBe(1);
      expect(engine.lastScanFailures).toHaveLength(1); // one-symbol strategy: the full failure set is one item
      expect(engine.lastError).toBe("DELTA_CANDLES_503");
      broken = false;
      await nextScan(engine);
      expect(engine.marketDataState).toBe("FRESH");
      expect(engine.entriesEnabled).toBe(true);
      expect(engine.lastScanFailures).toEqual([]);
      expect(engine.lastError).toBeNull();
    });

    it("an outer scanner exception closes the gate, is reported as the latest scan, and recovers", async () => {
      const { engine } = await runningEngine();
      const original = Object.getOwnPropertyDescriptor(candleguardConfig, "allowedSymbols")!;
      try {
        Object.defineProperty(candleguardConfig, "allowedSymbols", { configurable: true, get() { throw new Error("scanner boom"); } });
        await nextScan(engine);
        expect(engine.entriesEnabled).toBe(false);
        expect(engine.marketDataState).toBe("STALE");
        expect(engine.lastError).toBe("scanner boom");
        expect(engine.lastScanFailures).toEqual([{ symbol: "*", reason: "SCANNER_EXCEPTION", error: "scanner boom" }]);
      } finally {
        Object.defineProperty(candleguardConfig, "allowedSymbols", original);
      }
      await nextScan(engine);
      expect(engine.entriesEnabled).toBe(true);
      expect(engine.lastScanFailures).toEqual([]);
    });

    it("a stalled scanner cannot leave entries enabled: the live gate and /health fail closed", async () => {
      const { engine } = await runningEngine();
      expect(engine.entriesEnabled).toBe(true);
      advance(MAX_SCAN_AGE_MS / 1000 + 1); // no scan completes
      expect(engine.entriesEnabled).toBe(true); // the stored flag is stale ...
      expect(engine.canEnter().blockers).toEqual(["MARKET_DATA_NOT_FRESH", "SCAN_NOT_RECENT"]); // both candle age and scan age independently fail closed
      expect((engine.health() as any).entriesEnabled).toBe(false);
      expect(engine.evaluateSignal("SOLUSD", freshCandles(), nowSec())).toMatchObject({ accepted: false, reason: "ENTRIES_BLOCKED" });
    });
  });

  describe("stop / force-stop / direct calls", () => {
    it("stop() closes the gate", async () => {
      const { engine } = await runningEngine();
      engine.stop();
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.canEnter().blockers).toContain("SCANNER_NOT_RUNNING");
    });

    it("force-stop closes the gate and a later scan cannot reopen it", async () => {
      const { engine } = await runningEngine();
      engine.forceStop();
      expect(engine.state).toBe("EMERGENCY");
      await nextScan(engine);
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.canEnter().blockers).toEqual(expect.arrayContaining(["ENGINE_NOT_RUNNING", "RECONCILIATION_NOT_OK"]));
    });

    it("evaluateSignal() (the only decision entry point) refuses while any requirement is missing", async () => {
      const { engine } = h.newEngine(allGoodClient());
      expect(engine.evaluateSignal("SOLUSD", freshCandles(), nowSec())).toMatchObject({ accepted: false, reason: "ENTRIES_BLOCKED", blockers: expect.arrayContaining(["ENGINE_NOT_RUNNING"]) });
    });

    it("evaluateSignal() is not blocked by the gate once every requirement is proven", async () => {
      const { engine } = await runningEngine();
      expect(engine.evaluateSignal("SOLUSD", freshCandles(), nowSec()).reason).not.toBe("ENTRIES_BLOCKED");
    });
  });

  describe("HTTP control endpoints (callable by anyone who can reach the port)", () => {
    it("POST /resume with a failing verification leaves entries closed and reports a safe result", async () => {
      candleguardConfig.liveOrders = true;
      const { engine, store } = h.newEngine(allGoodClient({ verifyAccount: async () => ({ ok: false, reason: "ACCOUNT_IDENTITY_MISMATCH" }) }));
      const base = await h.listen(createCandleguardApp(engine, store));
      const body = await fetch(`${base}/candleguard/resume`, { method: "POST" }).then((r) => r.json());
      expect(body).toEqual({ ok: false, error: "ACCOUNT_IDENTITY_MISMATCH" });
      const health = await fetch(`${base}/candleguard/health`).then((r) => r.json());
      expect(health.entriesEnabled).toBe(false);
      expect(health.account).toBe("UNVERIFIED");
    });

    it("POST /start never reports entries enabled before a fresh scan, and /force-stop closes them", async () => {
      candleguardConfig.liveOrders = true;
      const { engine, store } = h.newEngine(allGoodClient());
      const base = await h.listen(createCandleguardApp(engine, store));
      const started = await fetch(`${base}/candleguard/start`, { method: "POST" }).then((r) => r.json());
      expect(started.ok).toBe(true);
      expect(started.entriesEnabled).toBe(false);
      await settle(engine);
      expect(engine.entriesEnabled).toBe(true);
      await fetch(`${base}/candleguard/force-stop`, { method: "POST" });
      const health = await fetch(`${base}/candleguard/health`).then((r) => r.json());
      expect(health.entriesEnabled).toBe(false);
      expect(health.engine).toBe("EMERGENCY");
    });
  });
});

describe("CANDLEGUARD has no order-placement entry points (audit regression guard)", () => {
  it("the real client exposes only read-only exchange calls", () => {
    // If this list changes, a human must re-audit every entry path before updating it.
    expect(Object.getOwnPropertyNames(CandleguardClient.prototype).sort()).toEqual([
      "constructor", "getCandles", "getFills", "getOpenOrders", "getOrderHistory", "getPositions", "getProducts", "getProfile",
      "hedgeCapability", "request", "sign", "verifyAccount",
    ]);
  });

  it("no CANDLEGUARD source issues a write request to the exchange", () => {
    const dir = path.resolve(__dirname, "../src/candleguard");
    for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const source = fs.readFileSync(path.join(dir, file), "utf8");
      expect(source, file).not.toMatch(/request\(\s*["'`](POST|PUT|PATCH|DELETE)/);
      expect(source, file).not.toMatch(/method:\s*["'`](POST|PUT|PATCH|DELETE)/);
    }
  });

  it("the real client can never report hedge mode as verified", async () => {
    expect(await new CandleguardClient("k", "s", "http://127.0.0.1:1").hedgeCapability()).toEqual({ verified: false, reason: "HEDGE_MODE_UNVERIFIED" });
  });
});
