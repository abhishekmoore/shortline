export type ExitStatus = "EXIT_INTENT_RECORDED" | "EXIT_SUBMITTING" | "EXIT_SUBMITTED" | "EXIT_PARTIAL" | "EXIT_FILLED" | "EXIT_REJECTED" | "EXIT_UNKNOWN" | "EXIT_RECONCILED";

export interface ExitIntent {
  cycleId: string;
  side: "LONG" | "SHORT";
  remaining: number;
  clientOrderId: string;
  status: ExitStatus;
  triggerCandle: number;
  attempt?: number;
  filled?: number;
}

export function recordIntent(cycleId: string, side: "LONG" | "SHORT", remaining: number, triggerCandle: number, attempt = 0): ExitIntent {
  return { cycleId, side, remaining, clientOrderId: attempt === 0 ? `${cycleId}-exit-${side.toLowerCase()}` : `${cycleId}-exit-${side.toLowerCase()}-r${attempt}`, status: "EXIT_INTENT_RECORDED", triggerCandle, attempt };
}

export function retryIsSafe(intent: ExitIntent, order: { state?: string; unfilled_size?: number } | null): { safe: boolean; reason: string } {
  if (intent.status === "EXIT_UNKNOWN") return { safe: false, reason: "TIMEOUT_UNKNOWN_NO_BLIND_RETRY" };
  if (!order) return { safe: false, reason: "ORDER_NOT_FOUND_REQUIRES_QUERY" };
  const state = String(order.state || "").toLowerCase();
  if (state === "open" || state === "pending" || Number(order.unfilled_size || 0) > 0 && state !== "cancelled" && state !== "rejected") {
    return { safe: false, reason: "PREVIOUS_ORDER_MAY_STILL_EXECUTE" };
  }
  if (state === "cancelled" || state === "rejected") return { safe: true, reason: "PREVIOUS_ORDER_CANNOT_EXECUTE" };
  return { safe: false, reason: "RETRY_NOT_PROVEN" };
}

export function statusFromOrder(order: { state?: string; size?: number; unfilled_size?: number } | null): ExitStatus {
  if (!order) return "EXIT_UNKNOWN";
  const state = String(order.state || "").toLowerCase();
  const filled = Number(order.size || 0) - Number(order.unfilled_size || 0);
  if (state === "rejected" || state === "cancelled") return "EXIT_REJECTED";
  if (filled > 0 && Number(order.unfilled_size || 0) > 0) return "EXIT_PARTIAL";
  if (state === "closed" || (Number(order.size || 0) > 0 && filled === Number(order.size))) return "EXIT_FILLED";
  if (state === "open" || state === "pending") return "EXIT_SUBMITTED";
  return "EXIT_UNKNOWN";
}

export function ownedByCycle(position: any, cycle: { id: string; entryOrderId?: string | null; hedgeOrderId?: string | null }): boolean {
  const links = [cycle.entryOrderId, cycle.hedgeOrderId, cycle.id].filter(Boolean).map(String);
  const marker = String(position?.client_order_id || position?.order_id || "");
  return links.some((link) => marker.includes(link));
}

export function canMarkClosed(input: { expectedLegs: string[]; intents: ExitIntent[]; ordersByClientId: Record<string, any> }): { ok: boolean; reason: string } {
  if (!input.expectedLegs.length) return { ok: false, reason: "NO_EXPECTED_LEGS_NOT_PROOF_OF_FLAT" };
  for (const side of input.expectedLegs) {
    const intent = input.intents.find((item) => item.side === side);
    const order = intent ? input.ordersByClientId[intent.clientOrderId] : null;
    if (!intent || !order) return { ok: false, reason: "EXIT_ORDER_NOT_RECONCILED" };
    if (statusFromOrder(order) !== "EXIT_FILLED") return { ok: false, reason: "EXIT_NOT_FILLED" };
  }
  return { ok: true, reason: "ALL_EXPECTED_LEGS_RECONCILED" };
}

export function ownershipAvailable(position: any): boolean {
  return Boolean(position && (position.client_order_id || position.order_id || position.originating_order_id));
}
