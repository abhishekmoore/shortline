export function reconcileRecovery(input: {
  dbCycle: { id: string; symbol: string; direction?: string; entryQty?: number | null; state?: string } | null;
  positions: unknown;
  orders: unknown;
}): { ok: boolean; reason: string; entriesAllowed: boolean } {
  if (!Array.isArray(input.positions) || !Array.isArray(input.orders)) return { ok: false, reason: "EXCHANGE_STATE_UNCERTAIN", entriesAllowed: false };
  const cycle = input.dbCycle;
  const owned = input.orders.filter((o: any) => String(o?.client_order_id || "").includes(cycle?.id || "no-cycle"));
  const sized = input.positions.filter((p: any) => Number.isFinite(Number(p?.size ?? p?.quantity)) && Math.abs(Number(p.size ?? p.quantity)) > 0);
  if (!cycle) return sized.length || owned.length ? { ok: false, reason: "UNRELATED_EXCHANGE_STATE", entriesAllowed: false } : { ok: true, reason: "FLAT", entriesAllowed: true };
  const same = sized.filter((p: any) => p.symbol === cycle.symbol);
  if (cycle.state === "HEDGED") {
    const long = same.find((p: any) => String(p.side).toUpperCase() === "LONG");
    const short = same.find((p: any) => String(p.side).toUpperCase() === "SHORT");
    if (!long || !short || Number(long.size ?? long.quantity) !== cycle.entryQty || Number(short.size ?? short.quantity) !== cycle.entryQty) {
      return { ok: false, reason: "HEDGE_LEGS_UNMATCHED", entriesAllowed: false };
    }
    if (owned.length < 2) return { ok: false, reason: "HEDGE_ORDERS_UNMATCHED", entriesAllowed: false };
    return { ok: true, reason: "HEDGED_MATCHED", entriesAllowed: true };
  }
  if (same.length !== 1) return { ok: false, reason: "POSITION_OWNERSHIP_UNMATCHED", entriesAllowed: false };
  const pos = same[0];
  if (cycle.direction && pos.side && String(pos.side).toUpperCase() !== cycle.direction) return { ok: false, reason: "DIRECTION_MISMATCH", entriesAllowed: false };
  if (cycle.entryQty != null && Number(pos.size ?? pos.quantity) !== cycle.entryQty) return { ok: false, reason: "QUANTITY_MISMATCH", entriesAllowed: false };
  if (!owned.length) return { ok: false, reason: "NO_OWNED_ORDER_LINK", entriesAllowed: false };
  return { ok: true, reason: "MATCHED", entriesAllowed: true };
}
