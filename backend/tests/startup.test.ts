import { describe, it, expect } from "vitest";
import { Orchestrator } from "../src/orchestrator.js";

describe("startup safety", () => {
  it("does not enable trading on construction", () => {
    const orch = new Orchestrator();
    const status = orch.getStatus();
    expect(status.tradingEnabled).toBe(false);
    expect(status.running).toBe(false);
    expect(status.pipeline.some((p: any) => p.name === "TradePlanner")).toBe(true);
    expect(status.state).toBe("STOPPED");
  });

  it("stop disables new entries without claiming the process is dead", () => {
    const orch = new Orchestrator();
    orch.stop();
    expect(orch.getStatus().entriesEnabled).toBe(false);
  });
});
