export function reconcileRecovery(input: {
  dbCycle: { id: string; symbol: string; direction?: string; entryQty?: number | null } | null;
  positions: unknown;
  orders: unknown;
}): { ok: boolean; reason: string; entriesAllowed: boolean } {
  if (!Array.isArray(input.positions) || !Array.isArray(input.orders)) {
    return { ok: false, reason: "EXCHANGE_STATE_UNCERTAIN", entriesAllowed: false };
  }
  const cycle = input.dbCycle;
  const owned = input.orders.filter((o: any) => String(o?.client_order_id || "").startsWith(`cg-`) && (!cycle || String(o.client_order_id).includes(cycle.id)));
  const sized = input.positions.filter((p: any) => Number.isFinite(Number(p?.size ?? p?.quantity)) && Math.abs(Number(p.size ?? p.quantity)) > 0);
  if (!cycle) {
    return sized.length || owned.length
      ? { ok: false, reason: "UNRELATED_EXCHANGE_STATE", entriesAllowed: false }
      : { ok: true, reason: "FLAT", entriesAllowed: true };
  }
  const sameSymbol = sized.filter((p: any) => p.symbol === cycle.symbol);
  if (sameSymbol.length !== 1) return { ok: false, reason: "POSITION_OWNERSHIP_UNMATCHED", entriesAllowed: false };
  const pos = sameSymbol[0];
  if (cycle.direction && pos.side && pos.side !== cycle.direction) return { ok: false, reason: "DIRECTION_MISMATCH", entriesAllowed: false };
  if (cycle.entryQty != null && Number(pos.size ?? pos.quantity) !== cycle.entryQty) return { ok: false, reason: "QUANTITY_MISMATCH", entriesAllowed: false };
  if (!owned.length) return { ok: false, reason: "NO_OWNED_ORDER_LINK", entriesAllowed: false };
  return { ok: true, reason: "MATCHED", entriesAllowed: true };
}
