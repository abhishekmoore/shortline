import { recordActivity } from "../activity.js";

export type AgentStatus = "IDLE" | "RUNNING" | "COMPLETED" | "WAITING" | "ERROR";

export abstract class BaseAgent {
  abstract name: string;
  status: AgentStatus = "IDLE";
  activity = "idle";
  symbol: string | null = null;
  startedAt: string | null = null;
  lastCompletedAt: string | null = null;
  lastResult: unknown = null;
  lastError: string | null = null;
  lastDurationMs: number | null = null;
  evaluations = 0;

  abstract run(input?: any): Promise<unknown>;

  begin(activity: string, symbol?: string) {
    this.status = "RUNNING";
    this.activity = activity;
    this.symbol = symbol ?? null;
    this.startedAt = new Date().toISOString();
    recordActivity({
      severity: "info",
      component: this.name,
      symbol,
      message: activity,
    });
  }

  complete(result: unknown, message: string, symbol?: string) {
    const started = this.startedAt ? Date.parse(this.startedAt) : Date.now();
    this.lastDurationMs = Date.now() - started;
    this.lastCompletedAt = new Date().toISOString();
    this.lastResult = result;
    this.lastError = null;
    this.evaluations += 1;
    this.status = "COMPLETED";
    this.activity = message;
    if (symbol) this.symbol = symbol;
    recordActivity({
      severity: "info",
      component: this.name,
      symbol,
      message,
      details: typeof result === "object" && result ? (result as Record<string, unknown>) : { result },
    });
  }

  fail(err: unknown, symbol?: string) {
    const started = this.startedAt ? Date.parse(this.startedAt) : Date.now();
    this.lastDurationMs = Date.now() - started;
    this.lastError = err instanceof Error ? err.message : String(err);
    this.status = "ERROR";
    this.activity = this.lastError;
    recordActivity({
      severity: "error",
      component: this.name,
      symbol,
      message: this.lastError,
    });
  }

  note(status: AgentStatus, activity: string, reason: string) {
    this.status = status;
    this.activity = activity;
    this.lastResult = { decision: status, reason };
    this.lastCompletedAt = new Date().toISOString();
    recordActivity({ severity: "info", component: this.name, message: activity, details: { reason } });
  }

  snapshot() {
    const result = this.lastResult as any;
    return {
      name: this.name,
      status: this.status,
      activity: this.activity,
      symbol: this.symbol,
      startedAt: this.startedAt,
      lastCompletedAt: this.lastCompletedAt,
      lastResult: this.lastResult,
      finding: result?.decision || result?.sentiment || null,
      reason: result?.reason || null,
      lastError: this.lastError,
      lastDurationMs: this.lastDurationMs,
      evaluations: this.evaluations,
    };
  }

  async execute(input?: any): Promise<unknown> {
    this.begin(`running ${this.name}`, input?.symbol);
    try {
      const result = await this.run(input);
      this.complete(result, `${this.name} completed`, input?.symbol);
      return result;
    } catch (err) {
      this.fail(err, input?.symbol);
      throw err;
    }
  }
}
