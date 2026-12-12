import crypto from "crypto";
import { Cycle } from "./strategy.js";
import { entryAccepted, hedgeCrossed, hedgeIsVerified, markPriceSide } from "./strategy.js";

export function createCycle(input: { symbol: string; direction: "LONG" | "SHORT"; referenceClose: number; signalTime: number }): Cycle {
  return {
    id: `cg-${input.signalTime}-${crypto.randomUUID().slice(0, 8)}`,
    symbol: input.symbol,
    direction: input.direction,
    referenceClose: input.referenceClose,
    state: "ENTERING",
    entryPrice: null,
    entryQty: null,
    hedgePrice: null,
    hedgeQty: null,
    sawFavorableSide: false,
  };
}

export function applyFill(cycle: Cycle, fill: number, qty: number): Cycle {
  if (!entryAccepted(cycle.direction, fill, cycle.referenceClose)) return { ...cycle, state: "CLOSED" };
  return { ...cycle, state: "OPEN", entryPrice: fill, entryQty: qty };
}

export function manageCycle(cycle: Cycle, price: number, positions: { side: string; size: number }[], nextCandleFinalized: boolean): Cycle {
  if (cycle.state === "OPEN") {
    markPriceSide(cycle, price);
    if (hedgeCrossed(cycle, price)) {
      const check = hedgeIsVerified(cycle.entryQty || 0, cycle.entryQty || 0, positions);
      return check.ok ? { ...cycle, state: "HEDGED", hedgeQty: cycle.entryQty } : { ...cycle, state: "HEDGE_PENDING" };
    }
  }
  if (nextCandleFinalized && (cycle.state === "OPEN" || cycle.state === "HEDGED")) return { ...cycle, state: "EXITING" };
  return cycle;
}

export function canOpenAnother(active: Cycle | null): boolean {
  return !active || active.state === "CLOSED";
}
