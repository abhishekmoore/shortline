import React, { useEffect, useState } from "react";

export default function Intelligence() {
  const [overview, setOverview] = useState<any>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [agents, setAgents] = useState<any[]>([]);
  const [recs, setRecs] = useState<any[]>([]);
  const [error, setError] = useState("");

  async function load() {
    try {
      const [o, opps, ag, rc] = await Promise.all([
        fetch("/intelligence/overview").then((r) => r.json()),
        fetch("/intelligence/opportunities").then((r) => r.json()),
        fetch("/intelligence/agents").then((r) => r.json()),
        fetch("/intelligence/recommendations").then((r) => r.json()),
      ]);
      setOverview(o);
      setRows(Array.isArray(opps) ? opps : []);
      setAgents(Array.isArray(ag) ? ag : []);
      setRecs(Array.isArray(rc) ? rc : []);
      setError("");
    } catch (e: any) {
      setError(e.message || "intelligence unavailable");
    }
  }

  useEffect(() => { load(); }, []);

  return (
    <main className="p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold tracking-[0.15em]">INTELLIGENCE</h2>
        <button onClick={load} className="hud-button">REFRESH</button>
      </div>
      {error ? <p className="text-red-400">{error}</p> : null}
      <section className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <Metric label="Opportunities" value={overview?.opportunities ?? "—"} />
        <Metric label="Missed" value={overview?.missed ?? "—"} />
        <Metric label="Correct rejects" value={overview?.correctlyRejected ?? "—"} />
        <Metric label="Recommendations" value={overview?.recommendations ?? "—"} />
      </section>
      <section>
        <h3 className="mb-2 text-sm tracking-widest">AGENT ACTIVITY</h3>
        <div className="space-y-1 text-sm">
          {agents.length ? agents.map((a) => <div key={a.created_at + a.agent}>{a.agent}: {a.status} — {a.summary}</div>) : <div>No runs yet.</div>}
        </div>
      </section>
      <section>
        <h3 className="mb-2 text-sm tracking-widest">OPPORTUNITIES</h3>
        <div className="overflow-auto text-sm">
          <table className="w-full">
            <thead><tr><th>Symbol</th><th>Move</th><th>Decision</th><th>Reason</th><th>MFE</th><th>MAE</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}><td>{r.symbol}</td><td>{r.move_pct}%</td><td>{r.classification || "pending"}</td><td>{r.rejection_reason || "—"}</td><td>{r.mfe_pct ?? "—"}</td><td>{r.mae_pct ?? "—"}</td></tr>
              ))}
            </tbody>
          </table>
          {!rows.length ? <p>No stored opportunities. Submit candles to /intelligence/analyze.</p> : null}
        </div>
      </section>
      <section>
        <h3 className="mb-2 text-sm tracking-widest">RECOMMENDATIONS</h3>
        {recs.length ? recs.map((r) => <p key={r.id}>{r.version}: {r.problem} ({r.status})</p>) : <p>None yet. A recommendation requires at least three similar misses.</p>}
      </section>
    </main>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return <div className="rounded border border-white/10 p-3"><div className="text-xs opacity-70">{label}</div><div className="text-xl">{value}</div></div>;
}
