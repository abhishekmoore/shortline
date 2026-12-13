// Error text that may be shown on the unauthenticated /health endpoint or written to the journal.
// Control characters are removed and the length is capped so exchange or library error strings
// cannot smuggle multi-line payloads into logs or the dashboard.
export function safeMessage(error: unknown, max = 200): string {
  const raw = typeof error === "string" ? error : (error as any)?.message;
  const text = String(raw ?? "UNKNOWN_ERROR").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
  return (text || "UNKNOWN_ERROR").slice(0, max);
}
