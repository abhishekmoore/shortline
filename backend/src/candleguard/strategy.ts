export type CycleState = "IDLE" | "ENTERING" | "OPEN" | "HEDGE_PENDING" | "HEDGED" | "EXITING" | "CLOSED" | "EMERGENCY" | "RECONCILIATION_REQUIRED";

export interface Cycle {
  id: string;
  symbol: string;
  direction: "LONG" | "SHORT";
  referenceClose: number;
  state: CycleState;
  entryPrice: number | null;
  entryQty: number | null;
  hedgePrice: number | null;
  hedgeQty: number | null;
  sawFavorableSide: boolean;
  signalTime?: number;
  entryOrderId?: string | null;
  hedgeOrderId?: string | null;
  exitOrderIds?: string[];
  exitTriggerCandle?: number | null;
  exitIntents?: any[];
}

export function entryAccepted(direction: "LONG" | "SHORT", fill: number, referenceClose: number): boolean {
  return direction === "LONG" ? fill > referenceClose : fill < referenceClose;
}

export function hedgeCrossed(cycle: Cycle, price: number): boolean {
  if (cycle.state !== "OPEN" || cycle.entryQty === null) return false;
  if (cycle.direction === "LONG") return cycle.sawFavorableSide && price <= cycle.referenceClose;
  return cycle.sawFavorableSide && price >= cycle.referenceClose;
}

export function markPriceSide(cycle: Cycle, price: number): Cycle {
  if (cycle.direction === "LONG" && price > cycle.referenceClose) cycle.sawFavorableSide = true;
  if (cycle.direction === "SHORT" && price < cycle.referenceClose) cycle.sawFavorableSide = true;
  return cycle;
}

export function hedgeIsVerified(initialQty: number, hedgeQty: number, positions: { side: string; size: number }[]): { ok: boolean; reason: string } {
  const long = positions.find((p) => p.side === "LONG")?.size || 0;
  const short = positions.find((p) => p.side === "SHORT")?.size || 0;
  if (long <= 0 || short <= 0) return { ok: false, reason: "OPPOSITE_ORDER_DID_NOT_CREATE_HEDGE" };
  if (long !== initialQty || short !== hedgeQty) return { ok: false, reason: "HEDGE_SIZE_MISMATCH" };
  return { ok: true, reason: "HEDGE_VERIFIED" };
}
