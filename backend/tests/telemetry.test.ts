import { describe, it, expect, beforeEach } from "vitest";
import { recordActivity, getActivity, clearActivity, activitySize } from "../src/activity.js";
import { Orchestrator } from "../src/orchestrator.js";

describe("activity feed", () => {
  beforeEach(() => clearActivity());

  it("stores newest events first and bounds history", () => {
    for (let i = 0; i < 250; i++) {
      recordActivity({ severity: "info", component: "test", message: `event-${i}` });
    }
    const events = getActivity(5);
    expect(events[0].message).toBe("event-249");
    expect(events).toHaveLength(5);
    expect(activitySize()).toBe(200);
  });
});

describe("operating state", () => {
  it("starts stopped and does not auto-enable trading", () => {
    const orch = new Orchestrator();
    const status = orch.getStatus();
    expect(status.state).toBe("STOPPED");
    expect(status.entriesEnabled).toBe(false);
    expect(status.tradingEnabled).toBe(false);
  });

  it("pause is rejected when not running", async () => {
    const orch = new Orchestrator();
    const result = await orch.pause();
    expect(result.ok).toBe(false);
    expect(result.state).toBe("STOPPED");
  });

  it("stop is idempotent when already stopped", async () => {
    const orch = new Orchestrator();
    const result = await orch.stop();
    expect(result.ok).toBe(true);
    expect(result.state).toBe("STOPPED");
  });
});
