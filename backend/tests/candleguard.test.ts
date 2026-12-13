import { describe, it, expect } from "vitest";
import { heikinAshi, lastFinalizedSignal } from "../src/candleguard/heikinAshi.js";
import { entryAccepted, hedgeCrossed, hedgeIsVerified, markPriceSide, Cycle } from "../src/candleguard/strategy.js";
import { CandleguardEngine } from "../src/candleguard/engine.js";
import { CandleguardStore } from "../src/candleguard/store.js";
import fs from "fs";

describe("CANDLEGUARD", () => {
  it("calculates Heikin-Ashi and skips doji", () => {
    const ha = heikinAshi([{ time: 1, open: 10, high: 12, low: 9, close: 11 }, { time: 2, open: 11, high: 11, low: 10, close: 10 }]);
    expect(ha[0].direction).toBe("SKIP");
    expect(ha[1].close).toBeCloseTo((11+11+10+10)/4);
  });

  it("uses only finalized candles", () => {
    const now = 120;
    const candles = [{ time: 0, open: 1, high: 2, low: 1, close: 2 }, { time: 60, open: 2, high: 3, low: 2, close: 2.5 }, { time: 120, open: 2.5, high: 2.6, low: 2.4, close: 2.55 }];
    const signal = lastFinalizedSignal(candles, now, 60);
    expect(signal?.referenceTime).toBe(60);
  });

  it("accepts entry only beyond the reference close", () => {
    expect(entryAccepted("LONG", 10.1, 10)).toBe(true);
    expect(entryAccepted("LONG", 10, 10)).toBe(false);
    expect(entryAccepted("SHORT", 9.9, 10)).toBe(true);
    expect(entryAccepted("SHORT", 10.1, 10)).toBe(false);
  });

  it("requires a real cross and verified opposite positions before hedge", () => {
    const cycle: Cycle = { id: "1", symbol: "SOLUSD", direction: "LONG", referenceClose: 100, state: "OPEN", entryPrice: 101, entryQty: 2, hedgePrice: null, hedgeQty: null, sawFavorableSide: false };
    expect(hedgeCrossed(cycle, 99)).toBe(false);
    markPriceSide(cycle, 101);
    expect(hedgeCrossed(cycle, 99)).toBe(true);
    expect(hedgeIsVerified(2, 2, [{ side: "LONG", size: 2 }]).ok).toBe(false);
    expect(hedgeIsVerified(2, 2, [{ side: "LONG", size: 2 }, { side: "SHORT", size: 2 }]).ok).toBe(true);
  });

  it("blocks entries while hedge mode is unverified", async () => {
    const file = `/tmp/cg-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    const engine = new CandleguardEngine(store, { getCandles: async () => [], getPositions: async () => [], hedgeCapability: async () => ({ verified: false, reason: "UNVERIFIED" }), verifyAccount: async () => ({ ok: true, reason: "ACCOUNT_VERIFIED" }) });
    process.env.SHYTOON_SUBACCOUNT_DELTA_KEY = "k";
    process.env.SHYTOON_SUBACCOUNT_DELTA_SECRET = "s";
    process.env.SHYTOON_SUBACCOUNT_DELTA_ID = "1";
    const result = await engine.start();
    expect(result.ok).toBe(true);
    expect(engine.entriesEnabled).toBe(false);
    expect(engine.hedgeVerified).toBe(false);
    fs.rmSync(file, { force: true });
  });
});
describe("CANDLEGUARD startup safeguards", () => {
  it("stays idle without credentials and does not call Delta", async () => {
    const file = `/tmp/cg-boot-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    let calls = 0;
    const client = { getCandles: async () => [], getPositions: async () => [], hedgeCapability: async () => { calls += 1; return { verified: false, reason: "x" }; }, verifyAccount: async () => { calls += 1; return { ok: true, reason: "x" }; } };
    delete process.env.SHYTOON_SUBACCOUNT_DELTA_KEY;
    delete process.env.SHYTOON_SUBACCOUNT_DELTA_SECRET;
    delete process.env.SHYTOON_SUBACCOUNT_DELTA_ID;
    const engine = new CandleguardEngine(store, client);
    const result = await engine.boot();
    expect(result).toEqual({ ok: true, state: "IDLE_NO_CREDENTIALS" });
    expect(engine.entriesEnabled).toBe(false);
    expect(calls).toBe(0);
    fs.rmSync(file, { force: true });
  });

  it("stays disabled when configuration disables the engine", async () => {
    process.env.CANDLEGUARD_ENABLED = "false";
    const file = `/tmp/cg-disabled-${Date.now()}.db`;
    const engine = new CandleguardEngine(new CandleguardStore(file));
    expect((await engine.boot()).state).toBe("DISABLED");
    expect(engine.entriesEnabled).toBe(false);
    delete process.env.CANDLEGUARD_ENABLED;
    fs.rmSync(file, { force: true });
  });
});
import { scanOnce, freshness, rawOrderValid } from "../src/candleguard/scanner.js";
import { CandleguardClient } from "../src/candleguard/client.js";

describe("CANDLEGUARD scanner", () => {
  it("processes missed candles in order and keeps one accepted signal", async () => {
    const last = new Map<string, number>([["SOLUSD", 0], ["AVAXUSD", 0]]);
    const candles = [
      { time: 0, open: 10, high: 12, low: 9, close: 11 },
      { time: 60, open: 11, high: 11.2, low: 8, close: 8.5 },
      { time: 120, open: 8.5, high: 9, low: 7, close: 7.5 },
    ];
    const persisted: string[] = [];
    const first = await scanOnce({ symbols: ["SOLUSD", "AVAXUSD"], nowSec: 200, lastProcessed: last, maxActiveCycles: 1, activeCount: 0, getCandles: async () => candles, persist: (row) => { persisted.push(`${row.symbol}:${row.candleTime}`); return { inserted: true, processed: true }; } });
    expect(first.results.filter((r) => r.symbol === "SOLUSD" && r.evaluated).map((r) => r.candleTime)).toEqual([60, 120]);
    expect(first.results.filter((r) => r.accepted).length).toBeLessThanOrEqual(1);
    expect(first.results.some((r) => r.reason === "SCAN_CAPACITY_RESERVED" || r.reason === "SKIP")).toBe(true);
    expect(first.results.some((r) => r.reason === "ACTIVE_CYCLE_EXISTS")).toBe(false);
    expect(persisted[0]).toBe("SOLUSD:60");
    const forming = await scanOnce({ symbols: ["SOLUSD"], nowSec: 100, lastProcessed: new Map(), maxActiveCycles: 1, activeCount: 0, getCandles: async () => candles, persist: () => ({ inserted: true, processed: true }) });
    expect(forming.results.some((r) => r.candleTime === 120)).toBe(false);
  });

  it("starts the scanner after account verification even when hedge mode is unverified", async () => {
    process.env.SHYTOON_SUBACCOUNT_DELTA_KEY = "k";
    process.env.SHYTOON_SUBACCOUNT_DELTA_SECRET = "s";
    process.env.SHYTOON_SUBACCOUNT_DELTA_ID = "1";
    const file = `/tmp/cg-scan-${Date.now()}.db`;
    let candleCalls = 0;
    const engine = new CandleguardEngine(new CandleguardStore(file), {
      getCandles: async () => { candleCalls += 1; return []; },
      getPositions: async () => [],
      hedgeCapability: async () => ({ verified: false, reason: "HEDGE_MODE_UNVERIFIED_NO_ORDER_PROBE" }),
      verifyAccount: async () => ({ ok: true, reason: "ACCOUNT_VERIFIED" }),
    });
    const result = await engine.start();
    expect(result.ok).toBe(true);
    expect(engine.entriesEnabled).toBe(false);
    expect(engine.scannerRunning).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(candleCalls).toBeGreaterThan(0);
    engine.stop();
    fs.rmSync(file, { force: true });
  });
});

describe("CANDLEGUARD scanner corrections", () => {
  it("reports stale when every symbol fails and does not call fresh for no new candle", () => {
    expect(freshness({ retrieved: 0, failed: 2, noNew: 0, latestFinalized: 0, nowSec: 200 })).toBe("STALE");
    expect(freshness({ retrieved: 1, failed: 1, noNew: 0, latestFinalized: 180, nowSec: 200 })).toBe("PARTIAL");
    expect(freshness({ retrieved: 1, failed: 0, noNew: 1, latestFinalized: 180, nowSec: 200 })).toBe("NO_NEW_CANDLE");
    expect(freshness({ retrieved: 1, failed: 0, noNew: 0, latestFinalized: 60, nowSec: 300 })).toBe("STALE");
    expect(freshness({ retrieved: 1, failed: 0, noNew: 0, latestFinalized: 180, nowSec: 200 })).toBe("FRESH");
  });

  it("does not advance dedupe state when persistence fails", async () => {
    const last = new Map<string, number>();
    const candles = [{ time: 0, open: 10, high: 12, low: 9, close: 11 }, { time: 60, open: 11, high: 11.2, low: 8, close: 8.5 }];
    await scanOnce({ symbols: ["SOLUSD"], nowSec: 180, lastProcessed: last, maxActiveCycles: 1, activeCount: 0, getCandles: async () => candles, persist: () => { throw new Error("db down"); } });
    expect(last.has("SOLUSD")).toBe(false);
  });
});
describe("CANDLEGUARD release blockers", () => {
  it("holds evaluation across a history gap and continues other symbols", async () => {
    const last = new Map<string, number>([["SOLUSD", 0], ["AVAXUSD", 0]]);
    const gap = [{ time: 0, open: 1, high: 2, low: 0.5, close: 1.5 }, { time: 180, open: 1.5, high: 2, low: 1, close: 1.8 }];
    const continuous = [{ time: 0, open: 1, high: 2, low: 0.5, close: 1.5 }, { time: 60, open: 1.5, high: 2, low: 1, close: 1.2 }];
    const result = await scanOnce({
      symbols: ["SOLUSD", "AVAXUSD"],
      nowSec: 240,
      lastProcessed: last,
      maxActiveCycles: 1,
      activeCount: 0,
      getCandles: async (symbol) => symbol === "SOLUSD" ? gap : continuous,
      persist: () => ({ inserted: true, processed: true }),
    });
    expect(result.results.find((r) => r.symbol === "SOLUSD")?.reason).toBe("HISTORY_GAP");
    expect(result.results.some((r) => r.symbol === "AVAXUSD" && r.evaluated)).toBe(true);
    expect(result.retrieved).toBe(2);
    expect(result.failed).toBe(0);
  });

  it("does not advance processed state when a duplicate is not already processed", async () => {
    const file = `/tmp/cg-dup-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    const first = store.persistSignal({ symbol: "SOLUSD", direction: "LONG", referenceClose: 1, bodyRatio: 0.5, status: "SIGNAL", reason: "SIGNAL", candleTime: 60 });
    const second = store.persistSignal({ symbol: "SOLUSD", direction: "LONG", referenceClose: 1, bodyRatio: 0.5, status: "SIGNAL", reason: "SIGNAL", candleTime: 60 });
    expect(first.inserted).toBe(true);
    expect(second.inserted).toBe(false);
    expect(second.processed).toBe(true);
    expect(store.signals().length).toBe(1);
    fs.rmSync(file, { force: true });
  });
});
import { hasContinuity } from "../src/candleguard/scanner.js";

describe("CANDLEGUARD sequence gaps", () => {
  it("detects a gap anywhere and ignores malformed order", () => {
    expect(hasContinuity(0, [{ time: 60 }, { time: 120 }])).toBe(true);
    expect(hasContinuity(0, [{ time: 120 }])).toBe(false);
    expect(hasContinuity(0, [{ time: 60 }, { time: 180 }])).toBe(false);
    expect(hasContinuity(0, [{ time: 60 }, { time: 60 }])).toBe(false);
    expect(hasContinuity(0, [{ time: 120 }, { time: 60 }])).toBe(false);
  });

  it("does not advance memory when gap baseline persistence fails", async () => {
    const last = new Map<string, number>([["SOLUSD", 0]]);
    const candles = [{ time: 0, open: 1, high: 2, low: 0.5, close: 1 }, { time: 60, open: 1, high: 2, low: 0.5, close: 1 }, { time: 180, open: 1, high: 2, low: 0.5, close: 1 }];
    await scanOnce({ symbols: ["SOLUSD"], nowSec: 240, lastProcessed: last, maxActiveCycles: 1, activeCount: 0, getCandles: async () => candles, persist: () => ({ inserted: false, processed: false }) });
    expect(last.get("SOLUSD")).toBe(0);
  });
});
describe("CANDLEGUARD raw response order", () => {
  it("accepts either monotonic direction and rejects mixed order", () => {
    const ascending = [{ time: 0 }, { time: 60 }, { time: 120 }];
    expect(rawOrderValid(ascending)).toBe(true);
    expect(rawOrderValid([...ascending].reverse())).toBe(true);
    expect(rawOrderValid([{ time: 0 }, { time: 120 }, { time: 60 }])).toBe(false);
    expect(rawOrderValid([{ time: 0 }, { time: 60 }, { time: 60 }])).toBe(false);
    expect(rawOrderValid([{ time: 0 }, { time: "bad" }])).toBe(false);
  });

  it("normalizes descending candles before processing", async () => {
    const last = new Map<string, number>();
    const ordered = [{ time: 0, open: 1, high: 2, low: 0.5, close: 1 }, { time: 60, open: 1, high: 2, low: 0.5, close: 1.1 }];
    const reversed = [...ordered].reverse();
    const result = await scanOnce({
      symbols: ["SOLUSD"],
      nowSec: 180,
      lastProcessed: last,
      maxActiveCycles: 1,
      activeCount: 0,
      getCandles: async () => reversed,
      persist: () => ({ inserted: true, processed: true }),
    });
    expect(result.results.find((r) => r.symbol === "SOLUSD")?.reason).toBe("FIRST_START_BASELINE");
    expect(last.get("SOLUSD")).toBe(60);
  });
});

describe("CANDLEGUARD Delta candle request", () => {
  it("sends required start/end Unix-second parameters", async () => {
    const originalFetch = globalThis.fetch;
    let requestedUrl = "";
    globalThis.fetch = (async (input: any) => {
      requestedUrl = String(input);
      return {
        ok: true,
        json: async () => ({ success: true, result: [] }),
      } as Response;
    }) as typeof fetch;
    try {
      const before = Math.floor(Date.now() / 1000);
      const client = new CandleguardClient("test-key", "test-secret", "https://delta.test");
      await client.getCandles("SOLUSD", "1m");
      const after = Math.floor(Date.now() / 1000);
      const url = new URL(requestedUrl);
      const start = Number(url.searchParams.get("start"));
      const end = Number(url.searchParams.get("end"));
      expect(url.pathname).toBe("/v2/history/candles");
      expect(url.searchParams.get("symbol")).toBe("SOLUSD");
      expect(url.searchParams.get("resolution")).toBe("1m");
      expect(Number.isInteger(start)).toBe(true);
      expect(Number.isInteger(end)).toBe(true);
      expect(end).toBeGreaterThanOrEqual(before);
      expect(end).toBeLessThanOrEqual(after);
      expect(end - start).toBe(2000 * 60);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
import { normalizeCandles, candleValid } from "../src/candleguard/candles.js";

describe("CANDLEGUARD candle integrity", () => {
  it("accepts ascending and descending and rejects mixed or invalid OHLC", () => {
    const asc = [{ time: 0, open: 1, high: 2, low: 0.5, close: 1.2 }, { time: 60, open: 1.2, high: 2, low: 1, close: 1.1 }];
    const desc = [...asc].reverse();
    expect(normalizeCandles(asc, 180).ok).toBe(true);
    expect(normalizeCandles(desc, 180).ok).toBe(true);
    expect(normalizeCandles([asc[1], asc[0], { ...asc[0], time: 120 }], 200).reason).toBe("CANDLE_ORDER_INVALID");
    expect(candleValid({ time: 0, open: 5, high: 4, low: 1, close: 2 })).toBe(false);
    expect(normalizeCandles([{ ...asc[0], finalized: false }], 180).reason).toBe("UNFINALIZED_CANDLE");
  });
});
import express from "express";
import { createCandleguardApp } from "../src/candleguard/server.js";

describe("CANDLEGUARD signals and cycles APIs", () => {
  it("returns empty arrays and persisted rows", async () => {
    const file = `/tmp/cg-api-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    const engine = { active: null, health: () => ({ engine: "STOPPED" }) } as any;
    const app = createCandleguardApp(engine, store);
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const empty = await fetch(`http://127.0.0.1:${port}/signals`).then((r) => r.json());
    expect(empty.signals).toEqual([]);
    store.persistSignal({ symbol: "SOLUSD", direction: "LONG", referenceClose: 1, bodyRatio: 0.5, status: "SIGNAL", reason: "SIGNAL", candleTime: 60 });
    store.saveCycle({ id: "cg-1", symbol: "SOLUSD", direction: "LONG", referenceClose: 1, state: "OPEN", entryPrice: 1, entryQty: 1, hedgePrice: null, hedgeQty: null });
    const signals = await fetch(`http://127.0.0.1:${port}/candleguard/signals`).then((r) => r.json());
    const cycles = await fetch(`http://127.0.0.1:${port}/candleguard/cycles`).then((r) => r.json());
    expect(signals.signals[0].symbol).toBe("SOLUSD");
    expect(cycles.cycles[0].id).toBe("cg-1");
    server.close();
    fs.rmSync(file, { force: true });
  });
});
describe("CANDLEGUARD recovery exposure", () => {
  it("does not treat a missing local cycle as flat without checking positions", async () => {
    const file = `/tmp/cg-rec-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    const flat = new CandleguardEngine(store, { getCandles: async () => [], getPositions: async () => [], hedgeCapability: async () => ({ verified: false, reason: "x" }), verifyAccount: async () => ({ ok: true, reason: "x" }) });
    await flat.recover();
    expect(flat.reconciliation).toBe("OK");
    const exposed = new CandleguardEngine(store, { getCandles: async () => [], getPositions: async () => [{ symbol: "SOLUSD", side: "LONG", size: 1 }], hedgeCapability: async () => ({ verified: false, reason: "x" }), verifyAccount: async () => ({ ok: true, reason: "x" }) });
    await exposed.recover();
    expect(exposed.reconciliation).toBe("UNRESOLVED");
    expect(exposed.entriesEnabled).toBe(false);
    store.saveCycle({ id: "cg-1", symbol: "SOLUSD", direction: "LONG", referenceClose: 1, state: "OPEN", entryPrice: 1, entryQty: 1, hedgePrice: null, hedgeQty: null, payload: JSON.stringify({ id: "cg-1", symbol: "SOLUSD", state: "OPEN" }) });
    const owned = new CandleguardEngine(store, { getCandles: async () => [], getPositions: async () => [], hedgeCapability: async () => ({ verified: false, reason: "x" }), verifyAccount: async () => ({ ok: true, reason: "x" }) });
    await owned.recover();
    expect(owned.reconciliation).toBe("UNRESOLVED");
    expect(owned.entriesEnabled).toBe(false);
    fs.rmSync(file, { force: true });
  });

  it("returns an empty cycle list and a query failure", async () => {
    const file = `/tmp/cg-api2-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    const app = createCandleguardApp({ active: null, health: () => ({}) } as any, store);
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const empty = await fetch(`http://127.0.0.1:${port}/candleguard/cycles`).then((r) => r.json());
    expect(empty.cycles).toEqual([]);
    store.cycles = () => { throw new Error("db down"); };
    const failed = await fetch(`http://127.0.0.1:${port}/candleguard/cycles`);
    expect(failed.status).toBe(500);
    const failedBody = await failed.json();
    // A failure must not be shaped like "zero rows": no cycles/count keys, only a safe error code.
    expect(failedBody).toEqual({ ok: false, error: "DATABASE_ERROR" });
    expect(failedBody.cycles).toBeUndefined();
    server.close();
    fs.rmSync(file, { force: true });
  });
});

describe("CANDLEGUARD signed position size", () => {
  async function recoverWith(positions: any[]) {
    const file = `/tmp/cg-size-${Date.now()}-${Math.random()}.db`;
    const store = new CandleguardStore(file);
    const engine = new CandleguardEngine(store, { getCandles: async () => [], getPositions: async () => positions, hedgeCapability: async () => ({ verified: false, reason: "x" }), verifyAccount: async () => ({ ok: true, reason: "x" }) });
    await engine.recover();
    fs.rmSync(file, { force: true });
    return engine;
  }

  it("treats positive, negative, zero, and invalid sizes correctly", async () => {
    expect((await recoverWith([{ size: 1 }])).reconciliation).toBe("UNRESOLVED");
    expect((await recoverWith([{ size: -2 }])).reconciliation).toBe("UNRESOLVED");
    expect((await recoverWith([{ size: 0 }])).reconciliation).toBe("OK");
    const invalid = await recoverWith([{ symbol: "SOLUSD" }]);
    expect(invalid.reconciliation).toBe("UNRESOLVED");
    expect(invalid.entriesEnabled).toBe(false);
    const short = await recoverWith([{ symbol: "SOLUSD", size: -1 }]);
    expect(short.reconciliation).toBe("UNRESOLVED");
    expect(short.entriesEnabled).toBe(false);
    expect(short.lastError).toBe("UNMANAGED_EXCHANGE_EXPOSURE");
  });
});
describe("CANDLEGUARD scanner fail closed", () => {
  it("disables entries when a later scan throws", async () => {
    const file = `/tmp/cg-scan-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    let calls = 0;
    const engine = new CandleguardEngine(store, {
      getCandles: async () => { calls += 1; if (calls > 1) throw new Error("boom"); return [{ time: 0, open: 1, high: 2, low: 0.5, close: 1 }, { time: 60, open: 1, high: 2, low: 0.5, close: 1.1 }]; },
      getPositions: async () => [],
      hedgeCapability: async () => ({ verified: true, reason: "ok" }),
      verifyAccount: async () => ({ ok: true, reason: "ok" }),
    });
    engine.hedgeVerified = true;
    engine.reconciliation = "OK";
    engine.accountVerified = true;
    engine.entriesEnabled = true;
    engine.scannerRunning = true;
    (engine as any).client = engine["client"];
    const cfg = await import("../src/candleguard/config.js");
    const original = cfg.candleguardConfig.allowedSymbols;
    Object.defineProperty(cfg.candleguardConfig, "allowedSymbols", { configurable: true, get() { throw new Error("scanner boom"); } });
    engine.entriesEnabled = true;
    await engine.scan();
    expect(engine.entriesEnabled).toBe(false);
    expect(engine.marketDataState).toBe("STALE");
    expect(engine.lastError).toBe("scanner boom");
    Object.defineProperty(cfg.candleguardConfig, "allowedSymbols", { configurable: true, value: original });
    fs.rmSync(file, { force: true });
  });
});
