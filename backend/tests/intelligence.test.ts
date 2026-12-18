import { describe, it, expect } from "vitest";
import { discoverOpportunities, earliestEntryIndex } from "../src/intelligence/agents/hunter.js";
import { analyseMiss } from "../src/intelligence/agents/miss.js";
import { research } from "../src/intelligence/agents/research.js";
import { IntelligenceGraph } from "../src/intelligence/graph.js";
import { IntelligenceStore } from "../src/intelligence/store.js";
import { createIntelligenceApp } from "../src/intelligence/server.js";
import type { Candle } from "../src/intelligence/types.js";

function decline(symbol = "ARIAUSD"): Candle[] {
  const out: Candle[] = [];
  let price = 2;
  for (let i = 0; i < 80; i++) {
    const drop = i > 60 ? 0.03 : 0.004;
    price = Math.max(0.4, price - drop);
    out.push({ time: 1_900_000_000 + i * 900, open: price + 0.01, high: price + 0.02, low: price - 0.01, close: price, volume: 5000 });
  }
  return out;
}

describe("SHORTLINE intelligence", () => {
  it("discovers a bearish move without treating it as a confirmed missed trade", () => {
    const candles = decline();
    const found = discoverOpportunities("ARIAUSD", candles);
    expect(found.length).toBeGreaterThan(0);
    expect(found[0].movePct).toBeGreaterThanOrEqual(2);
    const entry = earliestEntryIndex(candles, found[0].highTime);
    expect(entry).toBeGreaterThan(0);
    expect(entry).toBeLessThan(candles.length);
  });

  it("reconstructs the decision from candles available at entry only", () => {
    const candles = decline();
    const opportunity = discoverOpportunities("ARIAUSD", candles).find((item) => earliestEntryIndex(candles, item.highTime) >= 50);
    expect(opportunity).toBeTruthy();
    const analysis = analyseMiss(opportunity!, candles);
    expect(Number(analysis.evidence.knowableCandles)).toBeLessThan(candles.length);
    expect(analysis.explanation.toLowerCase()).not.toContain("would have known");
    expect(["ENTRY_MISSED", "LATE_DETECTION", "NO_VALID_SHORT_SETUP", "TARGET_BLOCKED_BY_SUPPORT", "NET_RR_BELOW_2", "CORRECT_REJECTION", "SCANNER_NOT_EVALUATED", "STOP_TOO_WIDE", "NO_REALISTIC_SUPPORT"]).toContain(analysis.classification);
  });

  it("does not recommend a strategy change from a single example", () => {
    const candles = decline();
    const [opportunity] = discoverOpportunities("BTWUSD", candles);
    const analysis = analyseMiss(opportunity, candles);
    expect(research([analysis])).toEqual([]);
  });

  it("persists a cycle and serves overview without placing orders", async () => {
    const store = new IntelligenceStore(":memory:");
    const graph = new IntelligenceGraph(store);
    const result = graph.run([{ symbol: "CAPUSD", candles: decline() }]);
    expect(result.opportunities.length).toBeGreaterThan(0);
    expect(store.overview().opportunities).toBeGreaterThan(0);
    const app = createIntelligenceApp(store);
    const server = app.listen(0);
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const health = await fetch(`http://127.0.0.1:${port}/intelligence/health`).then((r) => r.json());
    expect(health.orders).toBe(false);
    server.close();
  });
});
