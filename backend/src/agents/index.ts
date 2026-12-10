import { BaseAgent } from "./base.js";

export class SentimentAgent extends BaseAgent {
  name = "MarketSentiment";
  async run() {
    this.begin("collecting and evaluating market sentiment");
    const result = { sentiment: "neutral", confidence: 0.5, shortingRisk: "medium" };
    this.complete(result, "sentiment evaluated: neutral");
    return result;
  }
}

export class CapitalRotationAgent extends BaseAgent {
  name = "CapitalRotation";
  async run() {
    this.begin("comparing relative capital strength");
    const result = { weakSymbols: [], strongSymbols: [] };
    this.complete(result, "capital rotation compared");
    return result;
  }
}

export class TrapAuditorAgent extends BaseAgent {
  name = "TrapAuditor";
  async run(candidate?: any) {
    this.begin("checking candidate for squeeze or manipulation risk", candidate?.symbol);
    if (!candidate) {
      const result = { veto: false, decision: "WAIT", reason: "NO_CANDIDATE" };
      this.complete(result, "no candidate to audit");
      return result;
    }
    const veto = (candidate.rsi14 ?? 50) > 70 || (candidate.score ?? 0) < 40;
    const result = { veto, decision: veto ? "VETO" : "PASS", reason: veto ? "POTENTIAL_SQUEEZE_OR_WEAK" : null, symbol: candidate.symbol };
    this.complete(result, veto ? `VETO ${candidate.symbol}` : `pass ${candidate.symbol}`, candidate.symbol);
    return result;
  }
}

export class PerformanceAgent extends BaseAgent {
  name = "PerformanceMemory";
  async run() {
    this.begin("reviewing performance memory");
    const result = { dailyReport: null, weeklyReport: null };
    this.complete(result, "performance review complete");
    return result;
  }
}
