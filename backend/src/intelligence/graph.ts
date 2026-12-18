import { analyseMiss } from "./agents/miss.js";
import { discoverOpportunities } from "./agents/hunter.js";
import { research, toRecommendations } from "./agents/research.js";
import { IntelligenceStore } from "./store.js";
import type { Candle, MissAnalysis, Opportunity } from "./types.js";

export interface GraphInput {
  symbol: string;
  candles: Candle[];
  scannerReason?: string | null;
}

export interface GraphResult {
  opportunities: Opportunity[];
  analyses: MissAnalysis[];
  recommendations: number;
}

export class IntelligenceGraph {
  constructor(private store: IntelligenceStore) {}

  run(inputs: GraphInput[]): GraphResult {
    const analyses: MissAnalysis[] = [];
    const opportunities: Opportunity[] = [];
    this.store.recordRun("opportunity-hunter", "running", `scanning ${inputs.length} symbols`);
    for (const input of inputs) {
      const found = discoverOpportunities(input.symbol, input.candles);
      opportunities.push(...found);
      for (const opportunity of found) {
        const id = this.store.saveOpportunity(opportunity);
        const analysis = analyseMiss(opportunity, input.candles, input.scannerReason);
        this.store.saveAnalysis(id, analysis);
        analyses.push(analysis);
      }
    }
    this.store.recordRun("opportunity-hunter", "completed", `${opportunities.length} opportunities`);
    this.store.recordRun("miss-analysis", "completed", `${analyses.length} classifications`);
    const findings = research(analyses);
    this.store.recordRun("strategy-research", "completed", `${findings.length} findings with at least 3 examples`);
    const recommendations = toRecommendations(findings);
    for (const recommendation of recommendations) this.store.saveRecommendation(recommendation);
    this.store.recordRun("trade-intelligence", "completed", `${recommendations.length} pending recommendations`);
    return { opportunities, analyses, recommendations: recommendations.length };
  }
}
