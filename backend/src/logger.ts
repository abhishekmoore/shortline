import pino from "pino";
import { config } from "./config.js";

export const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: "shortline" },
  timestamp: pino.stdTimeFunctions.isoTime,
  formatters: {
    level: (label) => ({ level: label }),
  },
});

export function logEvent(event: {
  eventId: string;
  severity: "info" | "warn" | "error" | "critical";
  component: string;
  message: string;
  symbol?: string;
  correlationId?: string;
  data?: Record<string, unknown>;
}) {
  logger[event.severity === "critical" ? "error" : event.severity]({
    ...event,
    ts: new Date().toISOString(),
  });
}
