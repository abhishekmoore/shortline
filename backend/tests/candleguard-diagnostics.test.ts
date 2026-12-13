import { describe, it, expect, vi } from "vitest";
import fs from "fs";
import path from "path";
import { execFileSync } from "child_process";
import { getBuildInfo, parseReleasePath, resetBuildInfoCacheForTests, resolveBuildInfo } from "../src/candleguard/build.js";
import { createCandleguardApp } from "../src/candleguard/server.js";
import { candleguardConfig } from "../src/candleguard/config.js";
import { advance, freshCandles, makeClient, nowSec, setupHarness, settle, verifiedHedge } from "./helpers/cgHarness.js";

const SHA_A = "11abafe6c03c19472106fb7d25ec957585ddb6dc";
const SHA_B = "cd15d1474e844ecc2f99ff6148b242570b2beea5";
const STAMP_A = "20261212131012";
const STAMP_B = "20261212185256";

describe("CANDLEGUARD build identity", () => {
  const h = setupHarness();

  // <root>/releases/<sha>-<stamp>/backend  and  <root>/app -> releases/<sha>-<stamp>  (as in production)
  function layout() {
    const root = fs.realpathSync(h.tmpDir("cg-build-"));
    for (const [sha, stamp] of [[SHA_A, STAMP_A], [SHA_B, STAMP_B]]) fs.mkdirSync(path.join(root, "releases", `${sha}-${stamp}`, "backend"), { recursive: true });
    fs.mkdirSync(path.join(root, "releases", "33efc6c3c3a74447dc2c93036b4f9911704c7da6", "backend"), { recursive: true }); // legacy dir, no timestamp
    const app = path.join(root, "app");
    fs.symlinkSync(path.join("releases", `${SHA_A}-${STAMP_A}`), app);
    return { root, app, backend: path.join(app, "backend") };
  }

  it("parses the sha and build time from a release path", () => {
    expect(parseReleasePath(`/opt/candleguard/releases/${SHA_A}-${STAMP_A}/backend`)).toEqual({ sha: SHA_A, builtAt: "2026-12-12T13:10:12Z", release: `${SHA_A}-${STAMP_A}` });
  });

  it("reports unknown for development paths, legacy release dirs and malformed names", () => {
    for (const p of [
      "", "/home/dev/shortline/backend", "/opt/candleguard/releases/33efc6c3c3a74447dc2c93036b4f9911704c7da6/backend",
      `/opt/candleguard/releases/${SHA_A.slice(0, 12)}-${STAMP_A}/backend`, `/opt/candleguard/releases/${SHA_A.toUpperCase()}-${STAMP_A}/backend`,
      `/opt/candleguard/releases/${SHA_A}-2026121213/backend`,
    ]) expect(parseReleasePath(p), p).toEqual({ sha: "unknown", builtAt: null, release: null });
  });

  it("resolveBuildInfo() follows the /app symlink to the real release directory", () => {
    const { backend } = layout();
    expect(resolveBuildInfo(backend)).toEqual({ sha: SHA_A, builtAt: "2026-12-12T13:10:12Z", release: `${SHA_A}-${STAMP_A}` });
  });

  it("an unresolvable path is unknown, not an exception", () => {
    expect(resolveBuildInfo("/definitely/not/here/backend")).toEqual({ sha: "unknown", builtAt: null, release: null });
  });

  it("a process started through the symlink sees the PHYSICAL release dir as its cwd, so it keeps reporting the release it is really running", () => {
    const { root, app, backend } = layout();
    // What systemd's WorkingDirectory=/opt/candleguard/app/backend does: chdir through the symlink.
    const cwdSeenByProcess = execFileSync(process.execPath, ["-e", "process.stdout.write(process.cwd())"], { cwd: backend }).toString();
    expect(cwdSeenByProcess).toBe(path.join(root, "releases", `${SHA_A}-${STAMP_A}`, "backend"));
    expect(resolveBuildInfo(cwdSeenByProcess).sha).toBe(SHA_A);
    // A later deploy re-points the symlink; the already-running process is unaffected, a fresh resolve of the link is not.
    fs.rmSync(app);
    fs.symlinkSync(path.join("releases", `${SHA_B}-${STAMP_B}`), app);
    expect(resolveBuildInfo(cwdSeenByProcess).sha).toBe(SHA_A);
    expect(resolveBuildInfo(backend).sha).toBe(SHA_B);
  });

  it("getBuildInfo() uses process.cwd(), caches the answer for the life of the process, and reports unknown for dev paths", () => {
    const { backend } = layout();
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(backend);
    resetBuildInfoCacheForTests();
    expect(getBuildInfo().sha).toBe(SHA_A);
    cwd.mockReturnValue("/home/dev/shortline/backend");
    expect(getBuildInfo().sha).toBe(SHA_A); // cached
    resetBuildInfoCacheForTests();
    expect(getBuildInfo()).toEqual({ sha: "unknown", builtAt: null, release: null });
  });

  it("engine.health() and GET /candleguard/health report the build that is actually running", async () => {
    const { backend } = layout();
    vi.spyOn(process, "cwd").mockReturnValue(backend);
    resetBuildInfoCacheForTests();
    const { engine, store } = h.newEngine(makeClient());
    expect((engine.health() as any).build).toEqual({ sha: SHA_A, builtAt: "2026-12-12T13:10:12Z", release: `${SHA_A}-${STAMP_A}` });
    const base = await h.listen(createCandleguardApp(engine, store));
    const body = await fetch(`${base}/candleguard/health`).then((r) => r.json());
    expect(body.build.sha).toBe(SHA_A);
  });
});

describe("CANDLEGUARD scan logging and diagnostics", () => {
  const h = setupHarness();
  const scanEvents = () => h.events().filter((e) => String(e.evt).startsWith("candleguard_scan"));

  async function engineWith(over: Parameters<typeof makeClient>[0]) {
    candleguardConfig.liveOrders = true;
    const made = h.newEngine(makeClient({ hedgeCapability: verifiedHedge, getCandles: async () => freshCandles(), ...over }));
    await h.startAndSettle(made.engine);
    return made.engine;
  }
  async function nextScan(engine: Awaited<ReturnType<typeof engineWith>>, seconds = 60) {
    advance(seconds);
    await engine.scan();
  }

  it("logs the first scan once and stays silent through normal FRESH / NO_NEW_CANDLE cycling", async () => {
    const engine = await engineWith({});
    expect(scanEvents()).toHaveLength(1);
    expect(scanEvents()[0]).toMatchObject({ evt: "candleguard_scan_state", marketData: "FRESH", entriesAllowed: true, blockers: [] });
    await engine.scan(); // same candles -> NO_NEW_CANDLE
    expect(engine.marketDataState).toBe("NO_NEW_CANDLE");
    await nextScan(engine); // new candle -> FRESH
    await engine.scan();
    await nextScan(engine);
    expect(scanEvents()).toHaveLength(1);
  });

  it("identical repeated failures are logged once; the recovery is logged exactly once; later healthy scans are silent", async () => {
    let broken = true;
    const engine = await engineWith({ getCandles: async () => { if (broken) throw new Error("DELTA_CANDLES_429"); return freshCandles(); } });
    for (let i = 0; i < 4; i += 1) await nextScan(engine);
    const failing = scanEvents();
    expect(failing).toHaveLength(1);
    expect(failing[0]).toMatchObject({ evt: "candleguard_scan_state", marketData: "STALE", failed: 20, lastError: "DELTA_CANDLES_429" });
    expect(failing[0].failures).toHaveLength(5);
    broken = false;
    await nextScan(engine);
    await nextScan(engine);
    await nextScan(engine);
    const all = scanEvents();
    expect(all.map((e) => e.evt)).toEqual(["candleguard_scan_state", "candleguard_scan_recovered"]);
    expect(all[1]).toMatchObject({ marketData: "FRESH", lastError: null, failures: [] });
  });

  it("an outer scan exception is logged once to the error log (not once per poll) and its recovery is logged", async () => {
    const engine = await engineWith({});
    const original = Object.getOwnPropertyDescriptor(candleguardConfig, "allowedSymbols")!;
    try {
      Object.defineProperty(candleguardConfig, "allowedSymbols", { configurable: true, get() { throw new Error("scanner boom"); } });
      for (let i = 0; i < 3; i += 1) await nextScan(engine);
    } finally {
      Object.defineProperty(candleguardConfig, "allowedSymbols", original);
    }
    expect(h.events("errors").filter((e) => e.evt === "candleguard_scan_error")).toEqual([{ evt: "candleguard_scan_error", error: "scanner boom" }]);
    await nextScan(engine);
    expect(scanEvents().map((e) => e.evt)).toEqual(["candleguard_scan_state", "candleguard_scan_recovered"]);
  });

  it("a failed start is logged to the error log", async () => {
    candleguardConfig.liveOrders = true;
    const { engine } = h.newEngine(makeClient({ verifyAccount: async () => ({ ok: false, reason: "ACCOUNT_IDENTITY_MISMATCH" }) }));
    await engine.start();
    expect(h.events("errors")).toEqual([{ evt: "candleguard_start_failed", error: "ACCOUNT_IDENTITY_MISMATCH" }]);
  });

  it("lastScanFailures always describes the latest scan only", async () => {
    let mode: "ok" | "partial" | "all" = "partial";
    const engine = await engineWith({ getCandles: async (symbol: string) => { if (mode === "all" || (mode === "partial" && symbol === "SOLUSD")) throw new Error("DELTA_CANDLES_500"); return freshCandles(); } });
    expect(engine.lastScanFailures.map((f) => f.symbol)).toEqual(["SOLUSD"]);
    mode = "ok";
    await nextScan(engine);
    expect(engine.lastScanFailures).toEqual([]);
    mode = "all";
    await nextScan(engine);
    expect(engine.lastScanFailures).toHaveLength(5);
    mode = "ok";
    await nextScan(engine);
    expect(engine.lastScanFailures).toEqual([]);
  });

  it("error text from the exchange is truncated and stripped of control characters before it reaches /health or the logs", async () => {
    const hostile = `${"A".repeat(500)}\n\u0007FORGED_LOG_LINE`;
    const engine = await engineWith({ getCandles: async () => { throw new Error(hostile); } });
    const health: any = engine.health();
    for (const text of [health.lastError, health.lastScanFailures[0].error]) {
      expect(text.length).toBeLessThanOrEqual(200);
      expect(text).not.toMatch(/[\u0000-\u001f\u007f]/);
    }
    expect(scanEvents()).toHaveLength(1); // still a single JSON line: the newline could not forge a second one
    expect(h.captured.logs).toHaveLength(1);
  });

  it("neither the logs nor /health contain configured credentials", async () => {
    const original = { key: candleguardConfig.apiKey, secret: candleguardConfig.apiSecret };
    candleguardConfig.apiKey = "SENTINEL_API_KEY_9f31";
    candleguardConfig.apiSecret = "SENTINEL_API_SECRET_77c2";
    try {
      let broken = true;
      const engine = await engineWith({ getCandles: async () => { if (broken) throw new Error("DELTA_CANDLES_429"); return freshCandles(); } });
      await nextScan(engine);
      broken = false;
      await nextScan(engine);
      const everything = JSON.stringify([h.captured.logs, h.captured.errors, engine.health()]);
      for (const secret of ["SENTINEL_API_KEY_9f31", "SENTINEL_API_SECRET_77c2", "test-key", "test-secret"]) expect(everything).not.toContain(secret);
    } finally {
      candleguardConfig.apiKey = original.key;
      candleguardConfig.apiSecret = original.secret;
    }
  });

  it("/health stays backward compatible: every pre-existing field is still present", async () => {
    const { engine } = h.newEngine(makeClient());
    const health = engine.health() as Record<string, unknown>;
    for (const key of ["process", "engine", "exchange", "marketData", "fetchCount", "failureCount", "reconciliation", "hedgeMode", "account", "entriesEnabled", "liveOrders", "credentialsAvailable", "uptimeSec", "lastHeartbeat", "lastCandleTs", "lastError", "activeCycle", "scanner", "lastPollAt", "symbolsScanned", "candlesEvaluated", "signalsGenerated", "signalsRejected"]) {
      expect(health, key).toHaveProperty(key);
    }
    expect(health).toHaveProperty("lastScanFailures");
    expect(health).toHaveProperty("build");
    expect(health).toHaveProperty("entryBlockers");
  });
});

describe("CANDLEGUARD API error handling", () => {
  const h = setupHarness();
  const LEAKY = /cg_signals|cg_cycles|no such table|SQLITE|SELECT|\/tmp\/|\/opt\/|\.db|node_modules|stack|\bat \w+.*\(|token|abc123|secret/i;

  async function app() {
    const { engine, store } = h.newEngine(makeClient());
    const base = await h.listen(createCandleguardApp(engine, store));
    return { base, store, engine };
  }

  it("an empty table is a 200 with zero rows; a persisted row is counted", async () => {
    const { base, store } = await app();
    for (const route of ["signals", "cycles"]) {
      const res = await fetch(`${base}/candleguard/${route}`);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toMatchObject({ ok: true, [route]: [], count: 0 });
    }
    store.persistSignal({ symbol: "SOLUSD", direction: "SKIP", referenceClose: 1, bodyRatio: null, status: "BASELINE", reason: "FIRST_START_BASELINE", candleTime: 60 });
    const body = await fetch(`${base}/candleguard/signals`).then((r) => r.json());
    expect(body.count).toBe(1);
    expect(body.signals[0].symbol).toBe("SOLUSD");
  });

  it("a real SQLite failure returns HTTP 500 with only a safe error code; details go to the server log only", async () => {
    const { base, store } = await app();
    store.db.exec("DROP TABLE cg_signals; DROP TABLE cg_cycles;");
    for (const route of ["signals", "cycles"]) {
      const res = await fetch(`${base}/candleguard/${route}`);
      const text = await res.text();
      expect(res.status).toBe(500);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(JSON.parse(text)).toEqual({ ok: false, error: "DATABASE_ERROR" });
      expect(text).not.toMatch(LEAKY);
    }
    const logged = h.events("errors").filter((e) => e.evt === "candleguard_api_error");
    expect(logged).toHaveLength(2);
    expect(logged[0].message).toMatch(/no such table: cg_signals/); // the detail is preserved server-side ...
    expect(logged[0].stack).toEqual(expect.any(String));
  });

  it("an error carrying SQL, paths, tokens and a stack never reaches the client, on any alias route", async () => {
    const { base, store } = await app();
    const nasty = new Error("SELECT * FROM cg_signals WHERE token='abc123' failed at /opt/candleguard/data/candleguard.db");
    store.signals = () => { throw nasty; };
    store.cycles = () => { throw nasty; };
    for (const route of ["/signals", "/candleguard/signals", "/cycles", "/candleguard/cycles"]) {
      const res = await fetch(`${base}${route}`);
      const text = await res.text();
      expect(res.status, route).toBe(500);
      expect(JSON.parse(text), route).toEqual({ ok: false, error: "DATABASE_ERROR" });
      expect(text, route).not.toMatch(LEAKY);
      expect(text, route).not.toContain("signals\":");
    }
    expect(h.captured.errors.join("\n")).toContain("abc123"); // ... in the server log only
  });

  it("a malformed JSON body gets a safe 400, not Express's HTML stack trace", async () => {
    const { base } = await app();
    const res = await fetch(`${base}/candleguard/stop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{not json" });
    const text = await res.text();
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toMatch(/application\/json/);
    expect(JSON.parse(text)).toEqual({ ok: false, error: "BAD_REQUEST" });
    expect(text).not.toMatch(/SyntaxError|node_modules|\bat \w+.*\(|<pre>/);
  });

  it("a rejecting control action returns a safe 500 and does not crash the process", async () => {
    const { store } = await app();
    const exploding: any = { active: null, health: () => ({}), start: async () => { throw new Error("secret /opt/candleguard/.env failure"); }, stop: () => { throw new Error("stop failed at /opt/x"); }, resume: async () => { throw new Error("x"); }, forceStop: () => { throw new Error("x"); } };
    const base = await h.listen(createCandleguardApp(exploding, store));
    for (const route of ["start", "stop", "resume", "force-stop"]) {
      const res = await fetch(`${base}/candleguard/${route}`, { method: "POST" });
      const text = await res.text();
      expect(res.status, route).toBe(500);
      expect(JSON.parse(text), route).toEqual({ ok: false, error: "INTERNAL_ERROR" });
      expect(text, route).not.toMatch(LEAKY);
    }
    expect(h.captured.errors.join("\n")).toContain("/opt/candleguard/.env");
  });
});
