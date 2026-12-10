import { describe, it, expect } from "vitest";
import { selectFuturesWallet } from "../src/delta/wallet.js";

describe("selectFuturesWallet", () => {
  it("selects USD even when it is not the first entry", () => {
    const summary = selectFuturesWallet([
      { asset_symbol: "INR", available_balance: "5000", balance: "5000" },
      { asset_symbol: "USD", available_balance: "98.09", balance: "100.50", blocked_margin: "2.41" },
      { asset_symbol: "BTC", available_balance: "0.01", balance: "0.01" },
    ]);
    expect(summary.source).toBe("usd");
    expect(summary.availableBalance).toBe(98.09);
    expect(summary.balance).toBe(100.5);
    expect(summary.blockedMargin).toBe(2.41);
  });

  it("returns null balances when USD wallet is missing", () => {
    const summary = selectFuturesWallet([
      { asset_symbol: "INR", available_balance: "10" },
    ]);
    expect(summary.source).toBe("missing");
    expect(summary.availableBalance).toBeNull();
    expect(summary.balance).toBeNull();
  });

  it("returns null balances on API-shaped empty or invalid data", () => {
    expect(selectFuturesWallet([]).availableBalance).toBeNull();
    expect(selectFuturesWallet(null).availableBalance).toBeNull();
    expect(selectFuturesWallet(undefined).availableBalance).toBeNull();
  });

  it("picks the USD wallet with the larger available balance if duplicates exist", () => {
    const summary = selectFuturesWallet([
      { asset_symbol: "USD", available_balance: "1.00", balance: "1.00" },
      { asset_symbol: "usd", available_balance: "98.09", balance: "98.09" },
    ]);
    expect(summary.availableBalance).toBe(98.09);
  });
});
