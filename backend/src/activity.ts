export type ActivitySeverity = "info" | "warn" | "error";

export interface ActivityEvent {
  id: string;
  ts: string;
  severity: ActivitySeverity;
  component: string;
  symbol?: string;
  message: string;
  details?: Record<string, unknown>;
}

const MAX_EVENTS = 200;
const events: ActivityEvent[] = [];

export function recordActivity(event: Omit<ActivityEvent, "id" | "ts"> & { id?: string; ts?: string }): ActivityEvent {
  const entry: ActivityEvent = {
    id: event.id || crypto.randomUUID(),
    ts: event.ts || new Date().toISOString(),
    severity: event.severity,
    component: event.component,
    symbol: event.symbol,
    message: event.message,
    details: event.details,
  };
  events.unshift(entry);
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  return entry;
}

export function getActivity(limit = 50): ActivityEvent[] {
  return events.slice(0, Math.max(1, Math.min(limit, MAX_EVENTS)));
}

export function clearActivity(): void {
  events.length = 0;
}

export function activitySize(): number {
  return events.length;
}
