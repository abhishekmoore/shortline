import React, { useState, useEffect } from "react";

function money(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value)) return "unavailable";
  return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function App() {
  const [loggedIn, setLoggedIn] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<any>(null);
  const [statusFresh, setStatusFresh] = useState(false);
  const [statusAt, setStatusAt] = useState<number>(0);
  const [account, setAccount] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [candles, setCandles] = useState<any[]>([]);
  const [message, setMessage] = useState("");
  const [symbol, setSymbol] = useState("SOLUSD");

  async function login(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ username, password }),
    });
    setLoggedIn(res.ok);
    setMessage(res.ok ? "Authenticated" : "Login failed");
  }

  async function control(path: string, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    const res = await fetch(path, { method: "POST", credentials: "include" });
    const body = await res.json().catch(() => ({}));
    setMessage(body.error || body.state || JSON.stringify(body));
    refreshStatus();
  }

  async function refreshStatus() {
    const now = Date.now();
    if (now - statusAt < 50000 && statusFresh) return;
    try {
      const res = await fetch("/admin/status", { credentials: "include" });
      if (!res.ok) {
        setStatusFresh(false);
        return;
      }
      setStatus(await res.json());
      setStatusFresh(true);
      setStatusAt(Date.now());
    } catch {
      setStatusFresh(false);
    }
  }

  async function refreshAccount() {
    const res = await fetch("/admin/account", { credentials: "include" });
    const body = await res.json().catch(() => null);
    setAccount(body);
  }

  async function refreshActivity() {
    const res = await fetch("/admin/activity?limit=40", { credentials: "include" });
    if (res.ok) {
      const body = await res.json();
      setActivity(body.events || []);
    }
  }

  async function loadCandles() {
    const res = await fetch(`/admin/candles/${symbol}`, { credentials: "include" });
    if (res.ok) setCandles(await res.json());
  }

  async function emergencyClose() {
    if (!window.confirm(`Emergency close ${symbol}?`)) return;
    const res = await fetch("/admin/emergency-close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ symbol, confirm: "CLOSE" }),
    });
    setMessage(JSON.stringify(await res.json()));
  }

  useEffect(() => {
    if (!loggedIn) return;
    refreshStatus();
    refreshAccount();
    refreshActivity();
    const timer = setInterval(() => {
      refreshActivity();
    }, 10000);
    const statusTimer = setInterval(() => {
      refreshStatus();
      refreshAccount();
    }, 60000);
    return () => {
      clearInterval(timer);
      clearInterval(statusTimer);
    };
  }, [loggedIn]);

  if (!loggedIn) {
    return (
      <div style={{ fontFamily: "system-ui", padding: 40, background: "#0f172a", color: "#e2e8f0", minHeight: "100vh" }}>
        <h1>SHORTLINE</h1>
        <form onSubmit={login}>
          <input placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} style={{ display: "block", margin: "8px 0", padding: 8, width: 240 }} />
          <input type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} style={{ display: "block", margin: "8px 0", padding: 8, width: 240 }} />
          <button type="submit" style={{ padding: "8px 16px" }}>Login</button>
        </form>
        {message && <p>{message}</p>}
      </div>
    );
  }

  const state = status?.state;
  const statusStale = !statusFresh || !statusAt || Date.now() - statusAt > 90000;
  const controlsDisabled = !status || statusStale || !state;
  const exposure = (status?.openPositionCount || 0) > 0 || status?.exposureUncertain;
  const canStart = !controlsDisabled && (state === "STOPPED" || state === "PAUSED");
  const canPause = !controlsDisabled && state === "RUNNING";
  const canStop = !controlsDisabled && state !== "STOPPED" && state !== "STOPPING";
  const lastClose = candles.length ? candles[candles.length - 1]?.close : null;

  return (
    <div style={{ fontFamily: "system-ui", padding: 24, background: "#0f172a", color: "#e2e8f0", minHeight: "100vh" }}>
      <h1>SHORTLINE</h1>
      <p style={{ opacity: 0.7 }}>LIVE-ONLY · SHORT · Isolated · Max 1 · 2% margin · 3x</p>
      <p>Operating state: <strong>{state || "loading"}</strong>{statusStale ? " (status unavailable)" : ""}{status?.lastError ? ` — ${status.lastError}` : ""}</p>
      {status?.protection && <p>Protection: {status.protection.verified ? "verified" : "not verified"}{status.protection.error ? ` — ${status.protection.error}` : ""}</p>}

      <div style={{ display: "flex", gap: 12, margin: "16px 0", flexWrap: "wrap" }}>
        <button disabled={!canStart} onClick={() => control("/admin/start")}>START</button>
        <button disabled={!canPause} onClick={() => control("/admin/pause")}>PAUSE</button>
        <button disabled={!canStop} onClick={() => control("/admin/stop", exposure ? "Exposure may exist. STOP disables new entries but continues managing the position. Continue?" : undefined)}>STOP</button>
        <button onClick={refreshAccount}>Wallet</button>
        <button onClick={emergencyClose} style={{ background: "#7f1d1d" }}>EMERGENCY CLOSE</button>
      </div>
      {message && <p style={{ fontSize: 14, opacity: 0.8 }}>{message}</p>}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24, marginTop: 24 }}>
        <section>
          <h2>Account</h2>
          <div style={{ background: "#1e293b", padding: 12, borderRadius: 8, fontSize: 14 }}>
            <p>Exchange: {account?.connected ? "connected" : "unavailable"}</p>
            <p>Available USD: {money(account?.availableBalance)}</p>
            <p>Balance: {money(account?.balance)}</p>
            <p>Blocked margin: {money(account?.blockedMargin)}</p>
            <p>Last refresh: {account?.refreshedAt || "not loaded"}</p>
            {account?.error && <p style={{ color: "#fca5a5" }}>{account.error}</p>}
          </div>
        </section>
        <section>
          <h2>Position</h2>
          <p>{exposure ? "EXPOSURE OR UNCERTAIN" : "NO OPEN POSITION"}</p>
          <p>Open positions: {status?.openPositionCount ?? "—"}</p>
          <p>Entries enabled: {status?.entriesEnabled ? "YES" : "NO"}</p>
          <p>Exposure uncertain: {status?.exposureUncertain ? "YES" : "NO"}</p>
        </section>
      </div>

      <section style={{ marginTop: 24 }}>
        <h2>Agents</h2>
        <ul>
          {(status?.agents || []).map((a: any) => (
            <li key={a.name}>
              {a.name}: {a.status} — {a.activity}
              {a.symbol ? ` (${a.symbol})` : ""}
              {a.lastError ? ` — error: ${a.lastError}` : ""}
              {typeof a.evaluations === "number" ? ` — evals ${a.evaluations}` : ""}
            </li>
          ))}
        </ul>
      </section>

      <section style={{ marginTop: 24 }}>
        <h2>Execution pipeline</h2>
        <ul>
          {(status?.pipeline || []).map((p: any) => (
            <li key={p.name}>{p.name}: {p.role} · {p.status} — {p.activity}</li>
          ))}
        </ul>
      </section>

      <section style={{ marginTop: 24 }}>
        <h2>Activity</h2>
        <div style={{ background: "#1e293b", padding: 12, borderRadius: 8, maxHeight: 280, overflow: "auto", fontSize: 13 }}>
          {activity.length === 0 && <p>No events yet</p>}
          {activity.map((e) => (
            <div key={e.id} style={{ marginBottom: 8 }}>
              <p>{e.ts} · {e.component}{e.symbol ? ` · ${e.symbol}` : ""} · {e.message}</p>
              {e.details && <pre style={{ margin: 0, opacity: 0.75 }}>{JSON.stringify(e.details)}</pre>}
            </div>
          ))}
        </div>
      </section>

      <section style={{ marginTop: 24 }}>
        <h2>Scanner progress</h2>
        <ul>
          {(status?.scannerProgress || []).map((p: any) => (
            <li key={p.symbol}>{p.symbol}: {p.outcome}{p.reason ? ` — ${p.reason}` : ""}</li>
          ))}
          {(status?.scannerProgress || []).length === 0 && <li>No scanner progress yet</li>}
        </ul>
      </section>

      <section style={{ marginTop: 24 }}>
        <h2>Chart — {symbol}</h2>
        <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
          <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} style={{ padding: 6 }} />
          <button onClick={loadCandles}>Load 15m candles</button>
        </div>
        <div style={{ background: "#1e293b", padding: 12, borderRadius: 8, minHeight: 120 }}>
          {candles.length === 0 ? <p>No data loaded</p> : <p>Last close: {lastClose} · {candles.length} candles</p>}
        </div>
      </section>
    </div>
  );
}
