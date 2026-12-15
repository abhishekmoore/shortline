export const MARGIN_ROI_EXIT_PERCENT = 2.5;

function finite(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

/** Margin ROI (%) = (position PNL / allocated margin) × 100. Not a price move. */
export function marginRoiPercent(pnl: unknown, margin: unknown): number | null {
  const profit = finite(pnl);
  const allocated = finite(margin);
  if (profit === null || allocated === null || allocated <= 0) return null;
  return (profit / allocated) * 100;
}

export function positionPnl(position: any): number | null {
  return finite(position?.unrealized_pnl) ?? finite(position?.unrealized_cashflow);
}

export function allocatedMargin(position: any): number | null {
  return finite(position?.margin) ?? finite(position?.position_margin);
}

/** True only when margin ROI is known and at least the threshold. Missing data does not exit. */
export function shouldExitOnMarginRoi(position: any, threshold = MARGIN_ROI_EXIT_PERCENT): { exit: boolean; roi: number | null } {
  const roi = marginRoiPercent(positionPnl(position), allocatedMargin(position));
  if (roi === null) return { exit: false, roi: null };
  return { exit: roi >= threshold, roi };
}
