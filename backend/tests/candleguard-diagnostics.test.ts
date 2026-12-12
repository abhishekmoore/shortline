import { describe, it, expect } from "vitest";
import fs from "fs";
import { parseReleasePath } from "../src/candleguard/build.js";
import { CandleguardEngine } from "../src/candleguard/engine.js";
import { CandleguardStore } from "../src/candleguard/store.js";
import { createCandleguardApp } from "../src/candleguard/server.js";
import { candleguardConfig } from "../src/candleguard/config.js";

const SHA = "11abafe6c03c19472106fb7d25ec957585ddb6dc";

function freshCandles() {
  const base = Math.floor(Date.now() / 1000 / 60) * 60;
  return [
    { time: base - 180, open: 10, high: 12, low: 9, close: 11 },
    { time: base - 120, open: 11, high: 11.5, low: 10, close: 10.5 },
    { time: base - 60, open: 10.5, high: 11, low: 10, close: 10.8 },
  ];
}

function makeEngine(file: string, opts: { accountVerified: boolean; getCandles: () => Promise<any[]> }) {
  const engine = new CandleguardEngine(new CandleguardStore(file), {
    getCandles: opts.getCandles,
    getPositions: async () => [],
    hedgeCapability: async () => ({ verified: true, reason: "ok" }),
    verifyAccount: async () => ({ ok: true, reason: "ok" }),
  });
  engine.accountVerified = opts.accountVerified;
  engine.hedgeVerified = true;
  engine.reconciliation = "OK";
  engine.scannerRunning = true;
  return engine;
}

describe("CANDLEGUARD build info", () => {
  it("reads the release sha and build time from the release path", () => {
    const info = parseReleasePath(`/opt/candleguard/releases/${SHA}-20261212131012/backend`);
    expect(info.sha).toBe(SHA);
    expect(info.builtAt).toBe("2026-12-12T13:10:12Z");
    expect(info.release).toBe(`${SHA}-20261212131012`);
  });

  it("reports unknown for paths that are not release directories", () => {
    expect(parseReleasePath("/opt/candleguard/releases/33efc6c3c3a74447dc2c93036b4f9911704c7da6/backend").sha).toBe("unknown");
    expect(parseReleasePath("").sha).toBe("unknown");
    expect(parseReleasePath("/home/dev/shortline/backend").release).toBeNull();
  });

  it("exposes build info and scan failures in health", () => {
    const file = `/tmp/cg-diag-health-${Date.now()}.db`;
    const engine = makeEngine(file, { accountVerified: true, getCandles: async () => [] });
    const health = engine.health() as any;
    expect(health.build).toEqual(expect.objectContaining({ sha: expect.any(String) }));
    expect(health.lastScanFailures).toEqual([]);
    fs.rmSync(file, { force: true });
  });
});

describe("CANDLEGUARD scan diagnostics", () => {
  it("records why candle fetches fail instead of staying silent", async () => {
    const file = `/tmp/cg-diag-fail-${Date.now()}.db`;
    const engine = makeEngine(file, { accountVerified: true, getCandles: async () => { throw new Error("DELTA_CANDLES_429"); } });
    await engine.scan();
    expect(engine.marketDataState).toBe("STALE");
    expect(engine.lastError).toBe("DELTA_CANDLES_429");
    expect(engine.lastScanFailures.length).toBeGreaterThan(0);
    expect(engine.lastScanFailures.length).toBeLessThanOrEqual(5);
    expect(engine.lastScanFailures[0]).toEqual(expect.objectContaining({ reason: "MARKET_DATA_FAILED", error: "DELTA_CANDLES_429" }));
    fs.rmSync(file, { force: true });
  });
});

describe("CANDLEGUARD entries require a verified account", () => {
  it("keeps entries disabled when the account is not verified, even if everything else passes", async () => {
    const original = candleguardConfig.liveOrders;
    candleguardConfig.liveOrders = true;
    const file = `/tmp/cg-diag-acct-${Date.now()}.db`;
    try {
      const engine = makeEngine(file, { accountVerified: false, getCandles: async () => freshCandles() });
      await engine.scan();
      expect(engine.marketDataState).toBe("FRESH");
      expect(engine.entriesEnabled).toBe(false);
      expect(engine.lastError).toBe("ACCOUNT_UNVERIFIED");
    } finally {
      candleguardConfig.liveOrders = original;
      fs.rmSync(file, { force: true });
    }
  });

  it("control: the same state with a verified account enables entries", async () => {
    const original = candleguardConfig.liveOrders;
    candleguardConfig.liveOrders = true;
    const file = `/tmp/cg-diag-acct-ok-${Date.now()}.db`;
    try {
      const engine = makeEngine(file, { accountVerified: true, getCandles: async () => freshCandles() });
      await engine.scan();
      expect(engine.marketDataState).toBe("FRESH");
      expect(engine.entriesEnabled).toBe(true);
    } finally {
      candleguardConfig.liveOrders = original;
      fs.rmSync(file, { force: true });
    }
  });
});

describe("CANDLEGUARD database errors are not hidden", () => {
  it("throws from the store and returns HTTP 500 from the API", async () => {
    const file = `/tmp/cg-diag-db-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    store.db.exec("DROP TABLE cg_signals");
    store.db.exec("DROP TABLE cg_cycles");
    expect(() => store.signals()).toThrow();
    expect(() => store.cycles()).toThrow();
    const app = createCandleguardApp({ active: null, health: () => ({}) } as any, store);
    const server = app.listen(0);
    const port = (server.address() as any).port;
    const signals = await fetch(`http://127.0.0.1:${port}/candleguard/signals`);
    const cycles = await fetch(`http://127.0.0.1:${port}/candleguard/cycles`);
    expect(signals.status).toBe(500);
    expect((await signals.json()).ok).toBe(false);
    expect(cycles.status).toBe(500);
    server.close();
    fs.rmSync(file, { force: true });
  });
});
