// Shared harness for the CANDLEGUARD review tests.
//
// Guarantees (applied around every test that calls setupHarness()):
//  - `Date` is frozen to a fixed instant (timers stay real; nothing waits on the wall clock).
//  - No test reaches the exchange: every client is an in-process test double, and the real
//    CandleguardClient is only constructed in tests that never call the network.
//  - Temp directories, HTTP servers, SQLite handles and engine timers are released in afterEach,
//    in the right order (stop engines -> await server close -> close DB -> delete files), even if
//    an assertion failed.
//  - Mutable config (liveOrders) and env (credentials) are snapshotted/restored per test, and
//    liveOrders starts each test as false so tests opt in explicitly.
import { afterEach, beforeEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import type { AddressInfo } from "net";
import type { Server } from "http";
import { CandleguardEngine } from "../../src/candleguard/engine.js";
import { CandleguardStore } from "../../src/candleguard/store.js";
import { candleguardConfig } from "../../src/candleguard/config.js";
import { createCandleguardApp } from "../../src/candleguard/server.js";
import { resetBuildInfoCacheForTests } from "../../src/candleguard/build.js";

export type Client = NonNullable<ConstructorParameters<typeof CandleguardEngine>[1]>;

export const FIXED_NOW_MS = Date.parse("2026-12-13T10:00:30.000Z");

// Test double for the exchange client. The default hedge verdict is UNVERIFIED, exactly like the
// real client. Tests that need the positive path must say so explicitly via verifiedHedge, which is
// a gate-logic positive control only (the real client can never return it: see the
// "real client" tests in candleguard-entry-gate.test.ts).
export function makeClient(over: Partial<Client> = {}): Client {
  return {
    getCandles: async () => [],
    getPositions: async () => [],
    hedgeCapability: async () => ({ verified: false, reason: "TEST_DOUBLE_UNVERIFIED" }),
    verifyAccount: async () => ({ ok: true, reason: "TEST_DOUBLE_ACCOUNT" }),
    ...over,
  };
}
export const verifiedHedge = async () => ({ verified: true, reason: "TEST_DOUBLE_GATE_POSITIVE_CONTROL" });

export const nowSec = () => Math.floor(Date.now() / 1000);

// Finalized, contiguous 1m candles whose newest one closed 60-119s before `atSec`.
export function freshCandles(atSec = nowSec(), count = 6) {
  const last = Math.floor(atSec / 60) * 60 - 60;
  return Array.from({ length: count }, (_, i) => {
    const time = last - (count - 1 - i) * 60;
    const up = i % 2 === 0;
    return { time, open: up ? 10 : 11, high: 12, low: 9, close: up ? 11 : 10 };
  });
}

export function advance(seconds: number) {
  vi.setSystemTime(Date.now() + seconds * 1000);
}

// Yields to the event loop until `cond` holds (no sleeping, no wall-clock dependence).
export async function until(cond: () => boolean, label = "condition", max = 500) {
  for (let i = 0; i < max; i += 1) {
    if (cond()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(`until(${label}) not met`);
}

export const settle = (engine: CandleguardEngine) => until(() => !(engine as any).scanning, "scan settled");

export function setupHarness() {
  const captured = { logs: [] as string[], errors: [] as string[] };
  const stores: CandleguardStore[] = [];
  const dirs: string[] = [];
  const engines: CandleguardEngine[] = [];
  const servers: Server[] = [];
  let originalLiveOrders = candleguardConfig.liveOrders;

  beforeEach(() => {
    originalLiveOrders = candleguardConfig.liveOrders;
    candleguardConfig.liveOrders = false;
    vi.stubEnv("SHYTOON_SUBACCOUNT_DELTA_KEY", "test-key");
    vi.stubEnv("SHYTOON_SUBACCOUNT_DELTA_SECRET", "test-secret");
    vi.stubEnv("SHYTOON_SUBACCOUNT_DELTA_ID", "1");
    vi.stubEnv("CANDLEGUARD_ENABLED", "true");
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(FIXED_NOW_MS);
    captured.logs = [];
    captured.errors = [];
    vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { captured.logs.push(args.join(" ")); });
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => { captured.errors.push(args.join(" ")); });
  });

  afterEach(async () => {
    for (const engine of engines.splice(0)) engine.stop();
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => { server.close(() => resolve()); (server as any).closeAllConnections?.(); });
    }
    for (const store of stores.splice(0)) { try { store.db.close(); } catch { /* already closed */ } }
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
    candleguardConfig.liveOrders = originalLiveOrders;
    resetBuildInfoCacheForTests();
    vi.unstubAllEnvs();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function tmpDir(prefix = "cg-test-") {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  }
  function newStore() {
    const store = new CandleguardStore(path.join(tmpDir(), "cg.db"));
    stores.push(store);
    return store;
  }
  function newEngine(client: Client, store = newStore()) {
    const engine = new CandleguardEngine(store, client);
    engines.push(engine);
    return { engine, store };
  }
  async function listen(app: ReturnType<typeof createCandleguardApp>) {
    const server = await new Promise<Server>((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
    servers.push(server);
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }
  const events = (source: "logs" | "errors" = "logs") => captured[source].map((line) => JSON.parse(line) as Record<string, any>);

  // Starts the engine and waits for the scanner's first poll to finish.
  async function startAndSettle(engine: CandleguardEngine) {
    const result = await engine.start();
    await settle(engine);
    return result;
  }

  return { captured, events, tmpDir, newStore, newEngine, listen, startAndSettle };
}
