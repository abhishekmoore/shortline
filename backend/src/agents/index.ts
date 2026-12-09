import { BaseAgent } from "./base.js";

export class SentimentAgent extends BaseAgent {
  name = "MarketSentiment";
  async run() {
    // Placeholder: in production pull broader market metrics
    return { sentiment: "neutral", confidence: 0.5, shortingRisk: "medium" };
  }
}

export class CapitalRotationAgent extends BaseAgent {
  name = "CapitalRotation";
  async run() {
    return { weakSymbols: [], strongSymbols: [] };
  }
}

export class TrapAuditorAgent extends BaseAgent {
  name = "TrapAuditor";
  async run(candidate?: any) {
    if (!candidate) return { veto: false };
    // Basic veto on extreme RSI or low score
    const veto = (candidate.rsi14 ?? 50) > 70 || (candidate.score ?? 0) < 40;
    return { veto, reason: veto ? "POTENTIAL_SQUEEZE_OR_WEAK" : null };
  }
}

export class TradePlannerAgent extends BaseAgent {
  name = "TradePlanner";
  async run(candidate?: any) {
    if (!candidate || !candidate.lastClose) return null;
    const entry = candidate.lastClose;
    const atr = candidate.atr || entry * 0.02;
    const sl = entry + atr * 1.5; // above for short
    const tp = entry - atr * 2.5; // below for short
    return {
      symbol: candidate.symbol,
      entry,
      stopLoss: sl,
      takeProfit: tp,
      leverage: 3,
    };
  }
}

export class PerformanceAgent extends BaseAgent {
  name = "PerformanceMemory";
  async run() {
    return { dailyReport: null, weeklyReport: null };
  }
}
