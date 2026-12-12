import { useEffect, useState } from "react";

export default function Candleguard() {
  const [health, setHealth] = useState<any>(null);
  const [signals, setSignals] = useState<any[]>([]);
  const [cycles, setCycles] = useState<any[]>([]);
  const [error, setError] = useState("");

  async function load() {
    try {
      const h = await fetch("/candleguard/health");
      if (!h.ok) throw new Error("candleguard_unavailable");
      setHealth(await h.json());
      const s = await fetch("/candleguard/signals");
      const sj = s.ok ? await s.json() : { signals: [] };
      if (!s.ok) throw new Error(sj.error || "signals_failed");
      setSignals(Array.isArray(sj.signals) ? sj.signals : []);
      const c = await fetch("/candleguard/cycles");
      const cj = c.ok ? await c.json() : { cycles: [] };
      if (!c.ok) throw new Error(cj.error || "cycles_failed");
      setCycles(Array.isArray(cj.cycles) ? cj.cycles : []);
      setError("");
    } catch (e: any) { setError(e.message || "unavailable"); }
  }
  useEffect(() => { load(); const id = setInterval(load, 10000); return () => clearInterval(id); }, []);
  async function action(path: string) {
    if (path.endsWith("force-stop") && !window.confirm("Force stop CANDLEGUARD only?")) return;
    await fetch(path, { method: "POST" });
    load();
  }

  return (
    <main className="p-6 space-y-6 max-w-7xl mx-auto">
      <section className="hud-panel p-5">
        <h2 className="text-lg">CANDLEGUARD 1M</h2>
        <p className="text-sm text-cyan-200/70">Independent live engine. Closing this page does not stop the VPS process.</p>
        {error && <p className="text-rose-300">{error}</p>}
        {health && <div className="grid md:grid-cols-4 gap-3 mt-4 text-sm">
          <p>Engine: {health.engine}</p><p>Exchange: {health.exchange}</p><p>Market: {health.marketData}</p><p>Reconciliation: {health.reconciliation}</p>
          <p>Hedge mode: {health.hedgeMode}</p><p>Account: {health.account}</p><p>Entries: {health.entriesEnabled ? "ENABLED" : "BLOCKED"}</p><p>Uptime: {health.uptimeSec}s</p>
        </div>}
        <div className="flex gap-2 mt-4">
          <button className="hud-button" onClick={() => action("/candleguard/start")}>START</button>
          <button className="hud-button" onClick={() => action("/candleguard/stop")}>STOP</button>
          <button className="hud-button" onClick={() => action("/candleguard/resume")}>RESUME</button>
          <button className="hud-button status-bad" onClick={() => action("/candleguard/force-stop")}>FORCE STOP</button>
        </div>
      </section>
      <section className="hud-panel p-5 overflow-x-auto">
        <h3>Signals</h3>
        <table className="hud-table"><thead><tr><th>Time</th><th>Symbol</th><th>Direction</th><th>Reference</th><th>Status</th><th>Reason</th></tr></thead>
          {signals.length === 0 && <p className="text-sm text-cyan-200/70">No persisted signals.</p>}
        <tbody>{signals.map((s) => <tr key={s.id}><td>{s.created_at}</td><td>{s.symbol}</td><td>{s.direction}</td><td>{s.reference_close}</td><td>{s.status}</td><td>{s.reason || "—"}</td></tr>)}</tbody>
        </table>
      </section>
      <section className="hud-panel p-5 overflow-x-auto">
        <h3>Cycles</h3>
        <table className="hud-table"><thead><tr><th>ID</th><th>Symbol</th><th>Direction</th><th>State</th><th>Entry</th><th>Hedge</th></tr></thead>
          {cycles.length === 0 && <p className="text-sm text-cyan-200/70">No persisted cycles.</p>}
        <tbody>{cycles.map((c) => <tr key={c.id}><td>{c.id}</td><td>{c.symbol}</td><td>{c.direction}</td><td>{c.state}</td><td>{c.entry_price ?? "N/A"}</td><td>{c.hedge_price ?? "N/A"}</td></tr>)}</tbody>
        </table>
      </section>
    </main>
  );
}
