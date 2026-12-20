import { config } from "../config.js";

export type RiskDecision = {
  approved: boolean;
  reasons: string[];
  code: "APPROVED" | "REJECTED";
};

export interface TradeCandidate {
  symbol: string;
  productId: number;
  side: "SHORT";
  leverage: number;
  allocatedMargin: number;
  availableBalance: number;
  equity: number;
  estimatedRisk: number;
  openPositionCount: number;
  hasValidSL: boolean;
  hasValidTP: boolean;
  spreadBps: number;
  volume24h: number;
  dataFresh: boolean;
  productValid: boolean;
}

export class RiskEngine {
  approve(c: TradeCandidate): RiskDecision {
    const reasons: string[] = [];

    if (c.side !== "SHORT") reasons.push("ONLY_SHORT_ALLOWED");
    if (config.EXCLUDED_SYMBOLS.includes(c.symbol)) reasons.push("SYMBOL_EXCLUDED");
    if (c.openPositionCount >= config.MAX_OPEN_POSITIONS) reasons.push("MAX_OPEN_POSITIONS");
    if (c.leverage > config.MAX_LEVERAGE || c.leverage < 1) reasons.push("INVALID_LEVERAGE");

    const maxMargin = c.availableBalance * config.MAX_MARGIN_FRACTION;
    if (c.allocatedMargin > maxMargin + 1e-6) reasons.push("MARGIN_ALLOCATION_EXCEEDED");
    if (!(c.equity > 0) || !Number.isFinite(c.estimatedRisk) || c.estimatedRisk <= 0) {
      reasons.push("INVALID_RISK_ESTIMATE");
    } else if (c.estimatedRisk > c.equity * config.MAX_RISK_PER_TRADE_FRACTION + 1e-8) {
      reasons.push("PER_TRADE_RISK_LIMIT_EXCEEDED");
    }

    if (!c.hasValidSL || !c.hasValidTP) reasons.push("INVALID_PROTECTIVE_LEVELS");
    if (c.spreadBps > 50) reasons.push("SPREAD_TOO_WIDE");
    if (c.volume24h < 10000) reasons.push("INSUFFICIENT_VOLUME");
    if (!c.dataFresh) reasons.push("STALE_MARKET_DATA");
    if (!c.productValid) reasons.push("INVALID_PRODUCT");

    return {
      approved: reasons.length === 0,
      reasons,
      code: reasons.length === 0 ? "APPROVED" : "REJECTED",
    };
  }
}
