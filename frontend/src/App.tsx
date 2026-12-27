import React, { useEffect, useState } from "react";
import Candleguard from "./Candleguard";
import Intelligence from "./Intelligence";

const NAMES: Record<string, string> = {
  MarketSentiment: "Market Sentiment Intelligence",
  CapitalRotation: "Capital Rotation Intelligence",
  MarketScanner: "Market Scanner",
  TrapAuditor: "Trap and Market Manipulation Auditor",
  TechnicalShort: "Technical Short Setup Analyst",
  PerformanceMemory: "Performance and Memory Intelligence",
  TradePlanner: "Trade Planning and Position Engine",
};

function money(v: number | null | undefined) {
  if (v === null || v === undefined || Number.isNaN(v)) return "unavailable";
  return v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export default function App() {
  const [checking, setChecking] = useState(true);
  const [loggedIn, setLoggedIn] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<any>(null);
  const [account, setAccount] = useState<any>(null);
  const [position, setPosition] = useState<any>(null);
  const [activity, setActivity] = useState<any[]>([]);
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<any>(null);
  const [historyError, setHistoryError] = useState("");
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyQuery, setHistoryQuery] = useState({ symbol: "", side: "", status: "", q: "", page: 1 });
  const [openPosition, setOpenPosition] = useState("");
  const [symbol, setSymbol] = useState("SOLUSD");
  const [activityFilter, setActivityFilter] = useState("ALL");
  const [activitySort, setActivitySort] = useState<"desc" | "asc">("desc");
  const [openEvent, setOpenEvent] = useState("");
  const [activityPage, setActivityPage] = useState(1);
  const [bot, setBot] = useState<"shortline" | "candleguard" | "intelligence">("shortline");

  async function refreshStatus() {
    const res = await fetch("/admin/status", { credentials: "include" });
    if (res.ok) setStatus(await res.json());
  }
  async function refreshAccount() {
    const res = await fetch("/admin/account", { credentials: "include" });
    if (res.ok) setAccount(await res.json());
  }
  async function refreshPosition() {
    const res = await fetch("/admin/position", { credentials: "include" });
    if (res.ok) setPosition(await res.json());
  }
  async function refreshActivity() {
    const res = await fetch("/admin/activity?limit=30", { credentials: "include" });
    if (res.ok) setActivity((await res.json()).events || []);
  }


  async function loadHistory(page = 1) {
    setHistoryLoading(true);
    setHistoryError("");
    const params = new URLSearchParams({ symbol: historyQuery.symbol, side: historyQuery.side, status: historyQuery.status, q: historyQuery.q, page: String(page) });
    try {
      const res = await fetch(`/admin/order-history?${params}`, { credentials: "include" });
      if (!res.ok) throw new Error("history_unavailable");
      setHistory(await res.json());
    } catch (e: any) {
      setHistoryError(e.message || "history_unavailable");
    } finally {
      setHistoryLoading(false);
    }
  }
  async function syncHistory() {
    setHistoryLoading(true);
    const res = await fetch("/admin/order-history/sync", { method: "POST", credentials: "include" });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) setHistoryError(body.error || "sync_failed");
    await loadHistory(1);
  }

  useEffect(() => {
    fetch("/admin/session", { credentials: "include" })
      .then((r) => r.ok ? r.json() : null)
      .then((body) => {
        if (body?.ok) setLoggedIn(true);
      })
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    if (!loggedIn) return;
    refreshStatus();
    refreshAccount();
    refreshPosition();
    refreshActivity();
    loadHistory();
    const activityTimer = setInterval(refreshActivity, 10000);
    const positionTimer = setInterval(() => {
      if (position?.flat === false) refreshPosition();
    }, 8000);
    const statusTimer = setInterval(() => {
      refreshStatus();
      refreshAccount();
      if (position?.flat !== false) refreshPosition();
    }, 60000);
    return () => {
      clearInterval(activityTimer);
      clearInterval(positionTimer);
      clearInterval(statusTimer);
    };
  }, [loggedIn, position?.flat]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch("/admin/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify({ username, password }),
    });
    setLoggedIn(res.ok);
    setMessage(res.ok ? "" : "Login failed");
  }

  async function logout() {
    await fetch("/admin/logout", { method: "POST", credentials: "include" });
    setLoggedIn(false);
    setStatus(null);
  }

  async function control(path: string, confirmText?: string) {
    if (confirmText && !window.confirm(confirmText)) return;
    const res = await fetch(path, { method: "POST", credentials: "include" });
    const body = await res.json().catch(() => ({}));
    setMessage(body.error || body.state || "");
    refreshStatus();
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

  const activityRows = [...activity]
    .filter((e) => activityFilter === "ALL" || e.component === activityFilter)
    .sort((a, b) => activitySort === "desc" ? String(b.ts).localeCompare(String(a.ts)) : String(a.ts).localeCompare(String(b.ts)));
  const activityComponents = ["ALL", ...Array.from(new Set(activity.map((e) => e.component).filter(Boolean)))];
  const activitySlice = activityRows.slice((activityPage - 1) * 12, activityPage * 12);

  if (checking) return <div className="command-shell text-slate-200 p-10">Checking session…</div>;

  if (!loggedIn) {
    return (
      <div className="command-shell flex items-center justify-center p-6">
        <form onSubmit={login} className="hud-panel w-full max-w-sm p-8">
          <h1 className="text-2xl font-semibold">SHORTLINE</h1>
          <p className="text-sm text-slate-400 mt-1">Live short futures desk</p>
          <input className="hud-input mt-6 w-full px-3 py-2" placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
          <input className="hud-input mt-3 w-full px-3 py-2" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <button className="hud-button mt-4 w-full font-medium">Login</button>
          {message && <p className="mt-3 text-sm text-rose-300">{message}</p>}
        </form>
      </div>
    );
  }

  const state = status?.state || "STOPPED";
  const pos = position?.position;
  const prot = position?.protection;

  return (
    <div className="command-shell">
      <header className="px-6 py-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3"><span className="live-dot" /><div><h1 className="text-xl font-semibold tracking-[0.2em]">{bot === "intelligence" ? "INTELLIGENCE" : bot === "shortline" ? "SHORTLINE" : "CANDLEGUARD"}</h1>
          <p className="text-xs text-cyan-200/70">LIVE · SHORT · Isolated · Max 1 · 1% risk cap · 3x</p></div></div>
        <div className="text-sm text-slate-300 flex gap-4 items-center">
          <span>Exchange: {account?.connected ? "connected" : "unavailable"}</span>
          <span>State: {state}</span>
          <button onClick={() => setBot(bot === "shortline" ? "candleguard" : "shortline")} className="hud-button">{bot === "shortline" ? "BOT #2 CANDLEGUARD" : "BOT #1 SHORTLINE"}</button>
          <button onClick={() => setBot("intelligence")} className="hud-button">INTELLIGENCE</button>
          <button onClick={logout} className="hud-button">Logout</button>
        </div>
      </header>

      {bot === "intelligence" ? <Intelligence /> : bot === "candleguard" ? <Candleguard /> : <main className="p-6 space-y-6 max-w-7xl mx-auto">
        <section className="grid md:grid-cols-4 gap-4">
          <Card title="Wallet equity" value={money(account?.balance)} />
          <Card title="Available balance" value={money(account?.availableBalance)} />
          <Card title="Allocated margin" value={money(status?.allocatedMargin)} />
          <Card title="Position notional" value={money(status?.positionNotional)} />
          <Card title="Leverage" value={status?.leverage ? `${status.leverage}x` : "—"} />
          <Card title="Entries" value={status?.entriesEnabled ? "ENABLED" : "DISABLED"} />
        </section>

        <section className="flex flex-wrap gap-2">
          <button disabled={state !== "STOPPED" && state !== "PAUSED"} onClick={() => control("/admin/start")} className="hud-button disabled:opacity-40">START</button>
          <button disabled={state !== "RUNNING"} onClick={() => control("/admin/pause")} className="hud-button disabled:opacity-40">PAUSE</button>
          <button disabled={state === "STOPPED"} onClick={() => control("/admin/stop", "STOP disables new entries and keeps managing exposure. Continue?")} className="hud-button disabled:opacity-40">STOP</button>
          <button onClick={emergencyClose} className="hud-button status-bad">EMERGENCY CLOSE</button>
          {message && <span className="text-sm text-slate-400 self-center">{message}</span>}
        </section>

        <section className="hud-panel p-5">
          <h2 className="text-lg font-medium mb-3">Current position</h2>
          {position?.error && <p className="text-rose-300">Sync failed: {position.error}</p>}
          {position?.flat && <p className="text-slate-400">EMPTY POSITION. Latest candidate: {status?.topCandidate?.symbol || "none"}</p>}
          {pos && (
            <div className="grid md:grid-cols-2 gap-4 text-sm">
              <div>
                <p>{pos.symbol} · SHORT · qty {pos.size}</p>
                <p>Entry: {money(pos.entryPrice)}</p>
                <p>Mark: {money(pos.markPrice)}</p>
                <p>Unrealized P&L: {money(pos.unrealizedPnl)}</p>
                <p>Leverage: {pos.leverage ?? "unavailable"}</p>
                <p>Margin: {money(pos.margin)}</p>
                <p>Liquidation: {money(pos.liquidationPrice)}</p>
                <p className="text-slate-500">Synced {position.syncedAt}</p>
              </div>
              <div>
                <p>Stop loss: {prot?.stopLoss ? `${money(prot.stopLoss.price)} · ${prot.stopLoss.status} · covers ${prot.stopLoss.covers ? "yes" : "NO"}` : "MISSING"}</p>
                <p>Take profit: {prot?.takeProfit ? `${money(prot.takeProfit.price)} · ${prot.takeProfit.status} · covers ${prot.takeProfit.covers ? "yes" : "NO"}` : "MISSING"}</p>
                {!prot?.verified && <p className="text-amber-300 mt-2">Protection not fully verified against position size.</p>}
                <div className="mt-3 text-xs text-slate-400">ENTRY {money(pos.entryPrice)} → MARK {money(pos.markPrice)} → SL {prot?.stopLoss ? money(prot.stopLoss.price) : "—"} → TP {prot?.takeProfit ? money(prot.takeProfit.price) : "—"}</div>
              </div>
            </div>
          )}
        </section>

        <section>
          <h2 className="text-lg font-medium mb-3">Agent command center</h2>
          <div className="grid md:grid-cols-2 gap-4">
            {(status?.agents || []).map((a: any) => (
              <article key={a.name} className="hud-panel p-4">
                <h3 className="font-medium">{NAMES[a.name] || a.name}</h3>
                <p className="text-xs text-cyan-300 mt-1">{a.status}</p>
                <p className="text-sm mt-2">{a.activity}</p>
                {a.symbol && <p className="text-sm text-slate-400">Symbol: {a.symbol}</p>}
                {a.finding && <p className="text-sm">Finding: {a.finding}</p>}
                {a.reason && <p className="text-sm text-slate-300">Reason: {a.reason}</p>}
                {a.lastError && <p className="text-sm text-rose-300">Error: {a.lastError}</p>}
                <p className="text-xs text-slate-500 mt-2">Last: {a.lastCompletedAt || "—"} · {a.lastDurationMs ?? "—"} ms</p>
              </article>
            ))}
            {(status?.pipeline || []).map((p: any) => (
              <article key={p.name} className="hud-panel p-4">
                <h3 className="font-medium">{NAMES[p.name] || p.name}</h3>
                <p className="text-xs text-cyan-300 mt-1">{p.status}</p>
                <p className="text-sm mt-2">{p.activity}</p>
                {p.lastResult?.reason && <p className="text-sm text-amber-300">Reason: {p.lastResult.reason}</p>}
                <p className="text-xs text-slate-500">Execution pipeline, not an autonomous scanner. Entries: {status?.entriesEnabled ? "enabled" : "disabled"}{status?.lock?.locked ? " · lock held" : ""}</p>
              </article>
            ))}
          </div>
        </section>

        <section className="hud-panel p-5">
          <h2 className="text-lg font-medium mb-3">Candidate analysis</h2>
          {(status?.candidates || []).length === 0 && <p className="text-slate-400">No evaluated pairs yet. Start the desk to scan.</p>}
          <div className="space-y-3">
            {(status?.candidates || []).map((c: any) => (
              <div key={c.symbol} className="border border-slate-800 rounded-xl p-3">
                <p className="font-medium">{c.symbol} · {c.status} · price {money(c.price)} · score {c.score ?? "—"}</p>
                <p className="text-xs text-slate-400">RSI {c.rsi14 ?? "—"} · EMA20 {c.ema20 ?? "—"} · EMA50 {c.ema50 ?? "—"}</p>
                {c.setup && <p className="text-xs text-slate-300">Setup {c.setup.setupType} · entry {money(c.setup.entry)} · SL {money(c.setup.stopLoss)} · TP {money(c.setup.takeProfit)} · gross {c.setup.grossRR} · net {c.setup.netRR} · support {money(c.setup.support)} · resistance {money(c.setup.resistance)}</p>}
                {c.qualification && <p className="text-xs text-amber-300">Qualification: {c.qualification}</p>}
                <ul className="mt-2 text-sm text-slate-300">
                  {(c.steps || []).map((s: any, i: number) => (
                    <li key={i}>{s.agent}: {s.decision} — {s.reason} ({s.evidence})</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>

        <section className="hud-panel p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h2 className="text-lg font-medium">BOT ORDER HISTORY</h2>
            <button onClick={syncHistory} className="hud-button text-sm">Refresh</button>
          </div>
          {historyLoading && <p className="text-slate-400">Loading bot order history…</p>}
          {historyError && <p className="text-rose-300">History error: {historyError}</p>}
          {history && (
            <>
              <div className="grid md:grid-cols-4 gap-3 text-sm mb-4">
                <p>Orders: {history.summary.totalOrders}</p>
                <p>Completed: {history.summary.completedPositions}</p>
                <p>Win rate: {history.summary.winRate ?? "N/A"}</p>
                <p className={history.summary.totalRealizedPnl >= 0 ? "text-emerald-300" : "text-rose-300"}>Realized P&L: {history.summary.totalRealizedPnl}</p>
              </div>
              <div className="flex flex-wrap gap-2 mb-3 text-sm">
                <input placeholder="Symbol" value={historyQuery.symbol} onChange={(e) => setHistoryQuery({ ...historyQuery, symbol: e.target.value.toUpperCase() })} className="hud-input px-2 py-1" />
                <select value={historyQuery.side} onChange={(e) => setHistoryQuery({ ...historyQuery, side: e.target.value })} className="hud-input px-2 py-1"><option value="">Side</option><option>BUY</option><option>SELL</option></select>
                <select value={historyQuery.status} onChange={(e) => setHistoryQuery({ ...historyQuery, status: e.target.value })} className="hud-input px-2 py-1"><option value="">Status</option><option>FILLED</option><option>PARTIALLY FILLED</option><option>CANCELLED</option><option>REJECTED</option></select>
                <input placeholder="Order or position ID" value={historyQuery.q} onChange={(e) => setHistoryQuery({ ...historyQuery, q: e.target.value })} className="hud-input px-2 py-1" />
                <button onClick={() => loadHistory(1)} className="hud-button">Apply</button>
              </div>
              <p className="text-xs text-slate-500 mb-2">Last sync: {history.syncedAt || "never"} · page {history.page} of {Math.max(1, Math.ceil(history.total / history.pageSize))}</p>
              {history.groups.length === 0 && <p className="text-slate-400">No Shortline bot orders found.</p>}
              <div className="overflow-auto">
                <table className="w-full text-sm">
                  <thead className="text-slate-400"><tr><th className="text-left">Time (IST)</th><th>Symbol</th><th>Side</th><th>Status</th><th>Entry</th><th>Exit</th><th>P&L</th><th>Fees</th></tr></thead>
                  <tbody>
                    {history.groups.map((g: any) => (
                      <React.Fragment key={g.positionId}>
                        <tr className="border-t border-slate-800 cursor-pointer" onClick={() => setOpenPosition(openPosition === g.positionId ? "" : g.positionId)}>
                          <td>{g.orders[0]?.timestamp ? new Date(g.orders[0].timestamp).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "N/A"}</td>
                          <td>{g.symbol}</td>
                          <td className={g.orders[0]?.side === "BUY" ? "text-emerald-300" : "text-rose-300"}>{g.orders[0]?.side || "N/A"}</td>
                          <td>{g.status}</td>
                          <td>{g.entryPrice ?? "N/A"}</td>
                          <td>{g.exitPrice ?? "N/A"}</td>
                          <td className={(g.realizedPnl || 0) >= 0 ? "text-emerald-300" : "text-rose-300"}>{g.realizedPnl ?? "N/A"}</td>
                          <td>{g.fees ?? "N/A"}</td>
                        </tr>
                        {openPosition === g.positionId && g.orders.map((o: any) => (
                          <tr key={o.exchangeOrderId} className="text-xs text-slate-300">
                            <td colSpan={8}>{o.role} · {o.orderType} · exchange {o.exchangeOrderId} · qty {o.quantity ?? "N/A"} · filled {o.filledQuantity ?? "N/A"} · remaining {o.remainingQuantity ?? "N/A"} · price {o.executionPrice ?? "N/A"} · SL {o.stopLoss ?? g.stopLoss ?? "N/A"} · TP {o.takeProfit ?? g.takeProfit ?? "N/A"} · {o.status} · SHORTLINE BOT</td>
                          </tr>
                        ))}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </section>

        <section className="hud-panel p-5 overflow-x-auto">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <h2 className="text-lg font-medium">Activity</h2>
            <div className="flex gap-2 text-sm">
              <select value={activityFilter} onChange={(e) => { setActivityFilter(e.target.value); setActivityPage(1); }} className="hud-input px-2 py-1">
                {activityComponents.map((c) => <option key={c}>{c}</option>)}
              </select>
              <button className="hud-button" onClick={() => setActivitySort(activitySort === "desc" ? "asc" : "desc")}>Time {activitySort}</button>
            </div>
          </div>
          {activitySlice.length === 0 && <p className="text-slate-400">No activity records.</p>}
          <table className="hud-table min-w-[760px]">
            <thead><tr><th>Timestamp</th><th>Component</th><th>Event</th><th>Symbol</th><th>Details</th><th>Status</th></tr></thead>
            <tbody>
              {activitySlice.map((e) => {
                const status = String(e.severity || "info").toUpperCase();
                const tone = status === "ERROR" || status === "CRITICAL" ? "status-bad" : status === "WARN" ? "status-warn" : "status-info";
                return (
                  <React.Fragment key={e.id}>
                    <tr onClick={() => setOpenEvent(openEvent === e.id ? "" : e.id)} className="cursor-pointer">
                      <td>{e.ts ? new Date(e.ts).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "N/A"}</td>
                      <td>{e.component || "N/A"}</td>
                      <td>{e.message || "N/A"}</td>
                      <td>{e.symbol || "—"}</td>
                      <td>{e.details ? "expand" : e.message || "—"}</td>
                      <td className={tone}>{status}</td>
                    </tr>
                    {openEvent === e.id && <tr><td colSpan={6}><pre className="text-xs text-slate-300 whitespace-pre-wrap">{JSON.stringify(e.details || e, null, 2)}</pre></td></tr>}
                  </React.Fragment>
                );
              })}
            </tbody>
          </table>
          <div className="mt-3 flex gap-2 text-sm">
            <button className="hud-button" disabled={activityPage === 1} onClick={() => setActivityPage(activityPage - 1)}>Prev</button>
            <span className="self-center">Page {activityPage}</span>
            <button className="hud-button" disabled={activityPage * 12 >= activityRows.length} onClick={() => setActivityPage(activityPage + 1)}>Next</button>
          </div>
        </section>

        <section className="text-sm text-slate-400">
          Manual candles for {symbol}
          <div className="mt-2 flex gap-2">
            <input value={symbol} onChange={(e) => setSymbol(e.target.value.toUpperCase())} className="rounded bg-slate-900 border border-slate-700 px-2 py-1" />
          </div>
        </section>
      </main>}
    </div>
  );
}

function Card({ title, value }: { title: string; value: string }) {
  return (
    <div className="hud-panel p-4">
      <p className="text-xs text-slate-400">{title}</p>
      <p className="text-lg mt-1">{value}</p>
    </div>
  );
}
