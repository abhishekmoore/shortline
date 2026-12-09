import { describe, it, expect } from "vitest";
import { ProductDiscovery } from "../src/delta/discovery.js";

describe("ProductDiscovery", () => {
  it("filters excluded symbols and non-futures", () => {
    const discovery = new ProductDiscovery({} as any);
    const products = [
      { id: 1, symbol: "BTCUSD", contract_type: "perpetual_futures", state: "live" },
      { id: 2, symbol: "SOLUSD", contract_type: "perpetual_futures", state: "live" },
      { id: 3, symbol: "ETHUSD", contract_type: "perpetual_futures", state: "live" },
      { id: 4, symbol: "SPOT", contract_type: "spot", state: "live" },
    ];
    // @ts-expect-error accessing private for test
    const eligible = products.filter((p) => discovery["isEligible"](p));
    expect(eligible.map((p) => p.symbol)).toEqual(["SOLUSD"]);
  });
});
