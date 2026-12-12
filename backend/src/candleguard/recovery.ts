export function reconcileRecovery(input: {
  dbCycle: { id: string; symbol: string } | null;
  positions: unknown;
  orders: unknown;
}): { ok: boolean; reason: string; entriesAllowed: boolean } {
  if (!Array.isArray(input.positions) || !Array.isArray(input.orders)) {
    return { ok: false, reason: "EXCHANGE_STATE_UNCERTAIN", entriesAllowed: false };
  }
  const ownedOrders = input.orders.filter((o: any) => String(o?.client_order_id || "").startsWith("cg-"));
  const openPositions = input.positions.filter((p: any) => Math.abs(Number(p?.size || p?.quantity || 0)) > 0);
  if (input.dbCycle && openPositions.length === 0 && ownedOrders.length === 0) {
    return { ok: false, reason: "DB_CYCLE_WITHOUT_EXCHANGE_EXPOSURE", entriesAllowed: false };
  }
  if (!input.dbCycle && (openPositions.length > 0 || ownedOrders.length > 0)) {
    return { ok: false, reason: "UNOWNED_OR_UNEXPECTED_EXCHANGE_STATE", entriesAllowed: false };
  }
  return { ok: true, reason: "RECONCILED", entriesAllowed: true };
}
