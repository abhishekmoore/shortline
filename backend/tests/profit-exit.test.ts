import { describe, it, expect } from "vitest";
import { marginRoiPercent, shouldExitOnMarginRoi, MARGIN_ROI_EXIT_PERCENT } from "../src/position/profitExit.js";

describe("SHORTLINE margin ROI exit", () => {
  it("calculates margin ROI from position PNL and allocated margin, not price movement", () => {
    expect(MARGIN_ROI_EXIT_PERCENT).toBe(2);
    expect(marginRoiPercent(5, 100)).toBe(5);
    expect(marginRoiPercent(3, 100)).toBe(3);
    expect(marginRoiPercent(3.9, 100)).toBeCloseTo(3.9);
    expect(marginRoiPercent(4.5, 100)).toBeCloseTo(4.5);
    // A 2.5% price move is not a 2.5% margin ROI. Only PNL / margin is used.
    expect(marginRoiPercent(5, 100)).not.toBe(1.667);
  });

  it("exits at exactly 2% and above, and not below", () => {
    expect(shouldExitOnMarginRoi({ unrealized_cashflow: "2", margin: "100" }).exit).toBe(true);
    expect(shouldExitOnMarginRoi({ unrealized_cashflow: "2.01", margin: "100" }).exit).toBe(true);
    expect(shouldExitOnMarginRoi({ unrealized_cashflow: "1.99", margin: "100" }).exit).toBe(false);
    expect(shouldExitOnMarginRoi({ unrealized_cashflow: "-2", margin: "100" }).exit).toBe(false);
  });

  it("uses the same PNL and margin fields the dashboard already reads", () => {
    expect(shouldExitOnMarginRoi({ unrealized_cashflow: "6", position_margin: "100" })).toEqual({ exit: true, roi: 6 });
    expect(shouldExitOnMarginRoi({ unrealized_pnl: "6", unrealized_cashflow: "1", margin: "100" }).roi).toBe(1);
    expect(shouldExitOnMarginRoi({ unrealized_pnl: "6", margin: "100", unrealized_cashflow: "1" }).roi).toBe(1);
  });

  it("does not exit when PNL or allocated margin is missing or invalid", () => {
    expect(shouldExitOnMarginRoi({ unrealized_pnl: "5" }).exit).toBe(false);
    expect(shouldExitOnMarginRoi({ margin: "100" }).exit).toBe(false);
    expect(shouldExitOnMarginRoi({ unrealized_cashflow: "5", margin: "0" }).exit).toBe(false);
    expect(shouldExitOnMarginRoi({ unrealized_cashflow: "5abc", margin: "100" }).exit).toBe(false);
    expect(shouldExitOnMarginRoi({ unrealized_cashflow: "5", margin: "" }).exit).toBe(false);
  });
});
