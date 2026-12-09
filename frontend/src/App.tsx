import React, { useState, useEffect } from "react";

export default function App() {
  const [loggedIn, setLoggedIn] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<any>(null);
  const [wallet, setWallet] = useState<any>(null);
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

  async function action(path: string) {
    const res = await fetch(path, { method: "POST", credentials: "include" });
    setMessage(JSON.stringify(await res.json()));
  }

  async function refreshStatus() {
    const res = await fetch("/admin/status", { credentials: "include" });
    if (res.ok) setStatus(await res.json());
  }

  async function refreshWallet() {
    const res = await fetch("/admin/wallet", { credentials: "include" });
    if (res.ok) setWallet(await res.json());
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
    if (loggedIn) refreshStatus();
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

  const lastClose = candles.length ? candles[candles.length - 1]?.close : null;

  return (
    <div style={{ fontFamily: "system-ui", padding: 24, background: "#0f172a", color: "#e2e8f0", minHeight: "100vh" }}>
      <h1>SHORTLINE</h1>
      <p style={{ opacity: 0.7 }}>LIVE-ONLY · SHORT · Isolated · Max 1 · 2% margin · 3x</p>

      <div style={{ display: "flex", gap: 12, margin: "16px 0", flexWrap: "wrap" }}>
        <button onClick={() => action("/admin/start")}>START</button>
        <button onClick={() => action("/admin/stop")}>STOP</button>
        <button onClick={refreshStatus}>Status</button>
        <button onClick={refreshWallet}>Wallet</button>
        <button onClick={emergencyClose} style={{ background: "#7f1d1d" }}>EMERGENCY CLOSE</button>
      </div>
      {message && <p style={{ fontSize: 14, opacity: 0.8 }}>{message}</p>}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24, marginTop: 24 }}>
        <section>
          <h2>Account</h2>
          <pre style={{ background: "#1e293b", padding: 12, borderRadius: 8, fontSize: 13, overflow: "auto" }}>
            {wallet ? JSON.stringify(wallet, null, 2) : "Click Wallet"}
          </pre>
        </section>
        <section>
          <h2>Position</h2>
          <p>{status?.openPositionCount > 0 ? `${status.openPositionCount} open` : "NO OPEN POSITION"}</p>
          <p>Trading enabled: {status?.tradingEnabled ? "YES" : "NO"}</p>
          <p>Available balance: {status?.availableBalance ?? "—"}</p>
        </section>
      </div>

      <section style={{ marginTop: 24 }}>
        <h2>Agents</h2>
        <ul style={{ columns: 2 }}>
          {(status?.agents || []).map((a: any) => (
            <li key={a.name}>{a.name}: {a.status}</li>
          ))}
        </ul>
      </section>

      <section style={{ marginTop: 24 }}>
        <h2>Top Candidate</h2>
        <pre style={{ background: "#1e293b", padding: 12, borderRadius: 8, fontSize: 13 }}>
          {status?.topCandidate ? JSON.stringify(status.topCandidate, null, 2) : "None"}
        </pre>
      </section>

      <section style={{ marginTop: 24 }}>
        <h2>Chart — {symbol}</h2>
        <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
          <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} style={{ padding: 6 }} />
          <button onClick={loadCandles}>Load 15m candles</button>
        </div>
        <div style={{ background: "#1e293b", padding: 12, borderRadius: 8, minHeight: 200 }}>
          {candles.length === 0 ? (
            <p>No data loaded</p>
          ) : (
            <div>
              <p>Last close: {lastClose}</p>
              <p>Candles loaded: {candles.length}</p>
              <p style={{ fontSize: 12, opacity: 0.6 }}>Entry / SL / TP lines will overlay once a position is active.</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
