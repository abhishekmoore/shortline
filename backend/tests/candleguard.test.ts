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
import { scanOnce } from "../src/candleguard/scanner.js";

describe("CANDLEGUARD scanner", () => {
  it("scans finalized candles once and continues after one symbol fails", async () => {
    const last = new Map<string, number>();
    const candles = [{ time: 0, open: 10, high: 12, low: 9, close: 11 }, { time: 60, open: 11, high: 11.2, low: 8, close: 8.5 }];
    const first = await scanOnce({ symbols: ["SOLUSD", "BAD"], nowSec: 180, lastProcessed: last, activeCycle: false, getCandles: async (symbol) => symbol === "BAD" ? Promise.reject(new Error("down")) : candles });
    const second = await scanOnce({ symbols: ["SOLUSD"], nowSec: 180, lastProcessed: last, activeCycle: false, getCandles: async () => candles });
    expect(first.find((r) => r.symbol === "BAD")?.reason).toBe("MARKET_DATA_FAILED");
    expect(first.find((r) => r.symbol === "SOLUSD")?.candleTime).toBe(60);
    expect(second[0].reason).toBe("DUPLICATE_CANDLE");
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
