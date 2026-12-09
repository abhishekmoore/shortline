export abstract class BaseAgent {
  abstract name: string;
  status: "idle" | "running" | "error" = "idle";
  lastRun: Date | null = null;
  lastError: string | null = null;

  abstract run(): Promise<unknown>;

  async execute(): Promise<void> {
    this.status = "running";
    try {
      await this.run();
      this.lastRun = new Date();
      this.lastError = null;
      this.status = "idle";
    } catch (err) {
      this.status = "error";
      this.lastError = err instanceof Error ? err.message : String(err);
      throw err;
    }
  }
}
