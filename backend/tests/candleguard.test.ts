import { describe, it, expect } from "vitest";
import { heikinAshi, lastFinalizedSignal } from "../src/candleguard/heikinAshi.js";
import { entryAccepted, hedgeCrossed, hedgeIsVerified, markPriceSide, Cycle } from "../src/candleguard/strategy.js";
import { CandleguardEngine } from "../src/candleguard/engine.js";
import { CandleguardStore } from "../src/candleguard/store.js";
import fs from "fs";

describe("CANDLEGUARD", () => {
  it("calculates Heikin-Ashi and skips doji", () => {
    const ha = heikinAshi([{ time: 1, open: 10, high: 12, low: 9, close: 11 }, { time: 2, open: 11, high: 11, low: 10, close: 10 }]);
    expect(ha[0].direction).toBe("SKIP");
    expect(ha[1].close).toBeCloseTo((11+11+10+10)/4);
  });

  it("uses only finalized candles", () => {
    const now = 120;
    const candles = [{ time: 0, open: 1, high: 2, low: 1, close: 2 }, { time: 60, open: 2, high: 3, low: 2, close: 2.5 }, { time: 120, open: 2.5, high: 2.6, low: 2.4, close: 2.55 }];
    const signal = lastFinalizedSignal(candles, now, 60);
    expect(signal?.referenceTime).toBe(60);
  });

  it("accepts entry only beyond the reference close", () => {
    expect(entryAccepted("LONG", 10.1, 10)).toBe(true);
    expect(entryAccepted("LONG", 10, 10)).toBe(false);
    expect(entryAccepted("SHORT", 9.9, 10)).toBe(true);
    expect(entryAccepted("SHORT", 10.1, 10)).toBe(false);
  });

  it("requires a real cross and verified opposite positions before hedge", () => {
    const cycle: Cycle = { id: "1", symbol: "SOLUSD", direction: "LONG", referenceClose: 100, state: "OPEN", entryPrice: 101, entryQty: 2, hedgePrice: null, hedgeQty: null, sawFavorableSide: false };
    expect(hedgeCrossed(cycle, 99)).toBe(false);
    markPriceSide(cycle, 101);
    expect(hedgeCrossed(cycle, 99)).toBe(true);
    expect(hedgeIsVerified(2, 2, [{ side: "LONG", size: 2 }]).ok).toBe(false);
    expect(hedgeIsVerified(2, 2, [{ side: "LONG", size: 2 }, { side: "SHORT", size: 2 }]).ok).toBe(true);
  });

  it("blocks entries while hedge mode is unverified", async () => {
    const file = `/tmp/cg-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    const engine = new CandleguardEngine(store, { getCandles: async () => [], getPositions: async () => [], hedgeCapability: async () => ({ verified: false, reason: "UNVERIFIED" }), verifyAccount: async () => ({ ok: true, reason: "ACCOUNT_VERIFIED" }) });
    process.env.SHYTOON_SUBACCOUNT_DELTA_KEY = "k";
    process.env.SHYTOON_SUBACCOUNT_DELTA_SECRET = "s";
    process.env.SHYTOON_SUBACCOUNT_DELTA_ID = "1";
    const result = await engine.start();
    expect(result.ok).toBe(true);
    expect(engine.entriesEnabled).toBe(false);
    expect(engine.hedgeVerified).toBe(false);
    fs.rmSync(file, { force: true });
  });
});

import { scanSymbols } from "../src/candleguard/scanner.js";
import { reconcileRecovery } from "../src/candleguard/recovery.js";
import { authorize, login } from "../src/candleguard/auth.js";
import { liveOrdersFailClosed } from "../src/candleguard/config.js";

describe("CANDLEGUARD runtime", () => {
  it("scans finalized candles once and blocks a second cycle", async () => {
    const last = new Map<string, number>();
    const candles = [{ time: 0, open: 10, high: 12, low: 9, close: 11 }, { time: 60, open: 11, high: 11.2, low: 8, close: 8.5 }];
    const first = await scanSymbols({ symbols: ["SOLUSD"], nowSec: 130, activeCycle: false, lastProcessed: last, getCandles: async () => candles });
    const second = await scanSymbols({ symbols: ["SOLUSD"], nowSec: 130, activeCycle: false, lastProcessed: last, getCandles: async () => candles });
    const blocked = await scanSymbols({ symbols: ["AVAXUSD"], nowSec: 130, activeCycle: true, lastProcessed: last, getCandles: async () => candles });
    expect(first[0].accepted).toBe(true);
    expect(second[0].reason).toBe("DUPLICATE_CANDLE");
    expect(blocked[0].reason).toBe("ACTIVE_CYCLE_EXISTS");
  });

  it("does not treat a database cycle as exchange exposure", () => {
    expect(reconcileRecovery({ dbCycle: { id: "1", symbol: "SOLUSD" }, positions: [], orders: [] }).entriesAllowed).toBe(false);
    expect(reconcileRecovery({ dbCycle: null, positions: null, orders: [] }).reason).toBe("EXCHANGE_STATE_UNCERTAIN");
  });

  it("requires auth and csrf for controls", () => {
    process.env.CANDLEGUARD_ADMIN_USERNAME = "ops";
    process.env.CANDLEGUARD_ADMIN_PASSWORD = "secret";
    const session = login("ops", "secret");
    expect(session).not.toBeNull();
    expect(authorize(session?.token, session?.csrf, true)).toBe(true);
    expect(authorize(session?.token, "wrong", true)).toBe(false);
    expect(authorize(undefined, undefined, false)).toBe(false);
  });

  it("fails closed on malformed or enabled live orders", () => {
    process.env.CANDLEGUARD_LIVE_ORDERS = "false";
    expect(liveOrdersFailClosed().ok).toBe(true);
    process.env.CANDLEGUARD_LIVE_ORDERS = "true";
    expect(liveOrdersFailClosed().reason).toBe("LIVE_ORDERS_UNEXPECTEDLY_ENABLED");
    process.env.CANDLEGUARD_LIVE_ORDERS = "yes";
    expect(liveOrdersFailClosed().reason).toBe("LIVE_ORDERS_MALFORMED");
    delete process.env.CANDLEGUARD_LIVE_ORDERS;
  });
});
import { createCycle, applyFill, manageCycle, canOpenAnother } from "../src/candleguard/lifecycle.js";

describe("CANDLEGUARD lifecycle", () => {
  it("creates one cycle and exits on the next candle", () => {
    const cycle = createCycle({ symbol: "SOLUSD", direction: "LONG", referenceClose: 100, signalTime: 60 });
    expect(cycle.id.startsWith("cg-")).toBe(true);
    const open = applyFill(cycle, 101, 2);
    expect(open.state).toBe("OPEN");
    const hedged = manageCycle({ ...open, sawFavorableSide: true }, 99, [{ side: "LONG", size: 2 }, { side: "SHORT", size: 2 }], false);
    expect(hedged.state).toBe("HEDGED");
    expect(manageCycle(hedged, 99, [], true).state).toBe("EXITING");
    expect(canOpenAnother(open)).toBe(false);
    expect(canOpenAnother({ ...open, state: "CLOSED" })).toBe(true);
  });

  it("rejects an entry that is not beyond the reference close", () => {
    const cycle = createCycle({ symbol: "SOLUSD", direction: "LONG", referenceClose: 100, signalTime: 60 });
    expect(applyFill(cycle, 100, 1).state).toBe("CLOSED");
  });
});
import { classifyOrder, submitOwnedOrder } from "../src/candleguard/exchange.js";

describe("CANDLEGUARD exchange boundary", () => {
  it("classifies partial, rejected and filled orders", () => {
    expect(classifyOrder({ state: "open", size: 4, unfilled_size: 1 })).toBe("PARTIAL");
    expect(classifyOrder({ state: "rejected", size: 1, unfilled_size: 1 })).toBe("REJECTED");
    expect(classifyOrder({ state: "closed", size: 2, unfilled_size: 0 })).toBe("FILLED");
  });

  it("does not submit when live orders are disabled", async () => {
    process.env.CANDLEGUARD_LIVE_ORDERS = "false";
    let called = false;
    const result = await submitOwnedOrder({ placeOrder: async () => { called = true; return {}; } }, { symbol: "SOLUSD" });
    expect(result.submitted).toBe(false);
    expect(called).toBe(false);
  });

  it("matches only owned cycle state and blocks ambiguity", () => {
    const cycle = { id: "cg-1", symbol: "SOLUSD", direction: "LONG", entryQty: 2 };
    expect(reconcileRecovery({ dbCycle: cycle, positions: [{ symbol: "SOLUSD", side: "LONG", size: 2 }], orders: [{ client_order_id: "cg-1" }] }).ok).toBe(true);
    expect(reconcileRecovery({ dbCycle: cycle, positions: [{ symbol: "ETHUSD", side: "LONG", size: 2 }], orders: [] }).reason).toBe("POSITION_OWNERSHIP_UNMATCHED");
    expect(reconcileRecovery({ dbCycle: null, positions: [{ symbol: "SOLUSD", side: "LONG", size: 2 }], orders: [] }).reason).toBe("UNRELATED_EXCHANGE_STATE");
  });
});
import { sizeOrder, isNextFinalizedCandle, hedgeVerifiedLegs } from "../src/candleguard/execution.js";

describe("CANDLEGUARD execution lifecycle", () => {
  it("sizes from contract metadata and rejects invalid contracts", () => {
    expect(sizeOrder({ state: "live", minimum_order_size: "1", contract_value: "1", tick_size: "0.1" }, 25, 1, 100).ok).toBe(false);
    expect(sizeOrder({ state: "live", minimum_order_size: "1", contract_value: "0.1", tick_size: "0.1" }, 25, 1, 10).ok).toBe(true);
    expect(sizeOrder({ state: "expired" }, 25, 1, 10).reason).toBe("CONTRACT_NOT_ACTIVE");
  });

  it("detects only the next finalized candle", () => {
    expect(isNextFinalizedCandle(60, [{ time: 60 }, { time: 120 }], 180)).toBe(true);
    expect(isNextFinalizedCandle(60, [{ time: 1 }], 180)).toBe(false);
  });

  it("requires both hedge legs", () => {
    expect(hedgeVerifiedLegs(2, [{ symbol: "SOLUSD", side: "LONG", size: 2 }], "SOLUSD")).toBe(false);
    expect(hedgeVerifiedLegs(2, [{ symbol: "SOLUSD", side: "LONG", size: 2 }, { symbol: "SOLUSD", side: "SHORT", size: 2 }], "SOLUSD")).toBe(true);
  });

  it("blocks entries when a hedged cycle does not match both legs", () => {
    const cycle = { id: "cg-1", symbol: "SOLUSD", direction: "LONG", entryQty: 2, state: "HEDGED" };
    expect(reconcileRecovery({ dbCycle: cycle, positions: [{ symbol: "SOLUSD", side: "LONG", size: 2 }], orders: [{ client_order_id: "cg-1" }] }).reason).toBe("HEDGE_LEGS_UNMATCHED");
  });
});
import { confirmedLegs, exitClientId, existingExit, submitExitLeg, exposureFlat } from "../src/candleguard/execution.js";

describe("CANDLEGUARD exit", () => {
  it("exits only confirmed remaining quantity and prevents duplicates", async () => {
    const legs = confirmedLegs("SOLUSD", [{ symbol: "SOLUSD", side: "LONG", size: 2 }, { symbol: "SOLUSD", side: "SHORT", size: 1 }]);
    expect(legs.map((l) => l.remaining)).toEqual([2, 1]);
    const id = exitClientId("cg-1", "LONG");
    expect(existingExit([{ client_order_id: id }], id)).toBeTruthy();
    process.env.CANDLEGUARD_LIVE_ORDERS = "false";
    let calls = 0;
    const result = await submitExitLeg({ placeOrder: async () => { calls += 1; return {}; } }, "cg-1", legs[0]);
    expect(result.submitted).toBe(false);
    expect(calls).toBe(0);
  });

  it("does not mark flat while any owned leg remains", () => {
    expect(exposureFlat("SOLUSD", [{ symbol: "SOLUSD", side: "LONG", size: 1 }])).toBe(false);
    expect(exposureFlat("SOLUSD", [])).toBe(true);
  });

  it("keeps an exiting cycle blocked until both hedged legs are flat", () => {
    const cycle = { id: "cg-1", symbol: "SOLUSD", direction: "LONG", entryQty: 2, state: "EXITING" };
    expect(reconcileRecovery({ dbCycle: cycle, positions: [{ symbol: "SOLUSD", side: "LONG", size: 1 }], orders: [{ client_order_id: "cg-1-exit-long" }] }).entriesAllowed).toBe(false);
  });
});
import { recordIntent, retryIsSafe, statusFromOrder, ownedByCycle } from "../src/candleguard/exit.js";

describe("CANDLEGUARD exit retry", () => {
  it("records intent separately from submission", () => {
    const intent = recordIntent("cg-1", "LONG", 2, 120);
    expect(intent.status).toBe("EXIT_INTENT_RECORDED");
    expect(intent.clientOrderId).toBe("cg-1-exit-long");
  });

  it("retries only after the previous order cannot execute", () => {
    const intent = recordIntent("cg-1", "LONG", 1, 120);
    expect(retryIsSafe(intent, { state: "open", unfilled_size: 1 }).safe).toBe(false);
    expect(retryIsSafe(intent, null).reason).toBe("ORDER_NOT_FOUND_REQUIRES_QUERY");
    expect(retryIsSafe(intent, { state: "rejected", unfilled_size: 0 }).safe).toBe(true);
    expect(retryIsSafe({ ...intent, status: "EXIT_UNKNOWN" }, { state: "rejected" }).reason).toBe("TIMEOUT_UNKNOWN_NO_BLIND_RETRY");
  });

  it("does not treat an unrelated same-symbol position as owned", () => {
    expect(ownedByCycle({ symbol: "SOLUSD", client_order_id: "other" }, { id: "cg-1", entryOrderId: "cg-1" })).toBe(false);
    expect(ownedByCycle({ symbol: "SOLUSD", order_id: "cg-1" }, { id: "cg-1", entryOrderId: "cg-1" })).toBe(true);
  });

  it("classifies partial, rejected and filled exits", () => {
    expect(statusFromOrder({ state: "open", size: 2, unfilled_size: 1 })).toBe("EXIT_PARTIAL");
    expect(statusFromOrder({ state: "rejected", size: 1, unfilled_size: 1 })).toBe("EXIT_REJECTED");
    expect(statusFromOrder({ state: "closed", size: 1, unfilled_size: 0 })).toBe("EXIT_FILLED");
    expect(statusFromOrder(null)).toBe("EXIT_UNKNOWN");
  });
});
import { canMarkClosed, ownershipAvailable } from "../src/candleguard/exit.js";

describe("CANDLEGUARD exit engine", () => {
  it("does not treat missing ownership metadata as owned", () => {
    expect(ownershipAvailable({ symbol: "SOLUSD", size: 2 })).toBe(false);
    expect(ownershipAvailable({ symbol: "SOLUSD", originating_order_id: "cg-1" })).toBe(true);
  });

  it("requires every expected leg to be filled before close", () => {
    const intent = recordIntent("cg-1", "LONG", 1, 120);
    expect(canMarkClosed({ expectedLegs: [], intents: [], ordersByClientId: {} }).reason).toBe("NO_EXPECTED_LEGS_NOT_PROOF_OF_FLAT");
    expect(canMarkClosed({ expectedLegs: ["LONG"], intents: [intent], ordersByClientId: { [intent.clientOrderId]: { state: "open", size: 1, unfilled_size: 1 } } }).ok).toBe(false);
    expect(canMarkClosed({ expectedLegs: ["LONG"], intents: [intent], ordersByClientId: { [intent.clientOrderId]: { state: "closed", size: 1, unfilled_size: 0 } } }).ok).toBe(true);
  });
});
describe("CANDLEGUARD exit engine machine", () => {
  it("creates one intent on the first T+1 tick and keeps reconciling", async () => {
    const file = `/tmp/cg-exit-${Date.now()}.db`;
    const store = new CandleguardStore(file);
    const calls: string[] = [];
    const client = {
      getCandles: async () => [{ time: 60 }, { time: 120 }],
      getPositions: async () => [{ symbol: "SOLUSD", side: "LONG", size: 1, client_order_id: "cg-1" }],
      getTicker: async () => ({ mark_price: 101 }),
      getOpenOrders: async () => [],
      getOrder: async (id: string) => { calls.push(id); return { state: "open", size: 1, unfilled_size: 1 }; },
      hedgeCapability: async () => ({ verified: false, reason: "UNVERIFIED" }),
      verifyAccount: async () => ({ ok: true, reason: "ACCOUNT_VERIFIED" }),
    };
    const engine = new CandleguardEngine(store, client as any);
    engine.active = { id: "cg-1", symbol: "SOLUSD", direction: "LONG", referenceClose: 100, state: "OPEN", entryPrice: 101, entryQty: 1, hedgePrice: null, hedgeQty: null, sawFavorableSide: true, signalTime: 60, entryOrderId: "cg-1" };
    await engine.tick();
    expect(engine.active?.state).toBe("EXITING");
    expect(engine.active?.exitIntents?.length).toBe(1);
    await engine.tick();
    expect(engine.active?.exitIntents?.length).toBe(1);
    expect(calls.length).toBeGreaterThan(0);
    fs.rmSync(file, { force: true });
  });

  it("does not close on an empty position list", () => {
    expect(canMarkClosed({ expectedLegs: [], intents: [], ordersByClientId: {} }).ok).toBe(false);
  });
});
