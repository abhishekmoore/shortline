import type { MissAnalysis, Recommendation, ResearchFinding } from "../types.js";

const IMPROVEMENTS: Record<string, Omit<ResearchFinding, "evidenceCount">> = {
  LATE_DETECTION: {
    problem: "Bearish moves are recognised only after price is already extended.",
    proposal: "Add an early-breakdown watch that marks a lower-high or support break before the 2 ATR extension filter rejects it.",
    example: "A coin breaks a recent swing low, pulls back, and rejects. The watch records the retest instead of waiting for a deeper close.",
    benefits: "Earlier entries with the same stop discipline.",
    risks: "More false breaks if the retest is not required.",
    backtest: "Requires the stored opportunity set. Not claimed from a single example.",
    outOfSample: "Not run until a later approved sample is separated.",
    paper: "Not available. No paper-trading feed is connected.",
  },
  NO_VALID_SHORT_SETUP: {
    problem: "Repeated bearish moves produce no recognised short structure.",
    proposal: "Review whether failed recovery and early breakdown are being classified before momentum.",
    example: "Price reclaims EMA20 and closes back below it. That is a failed recovery, not an absence of structure.",
    benefits: "Fewer unexplained misses.",
    risks: "Looser structure can admit weak trends.",
    backtest: "Count this class across the stored set before changing rules.",
    outOfSample: "Not run.",
    paper: "Not available.",
  },
  NET_RR_BELOW_2: {
    problem: "Valid structure is rejected because the nearest support does not pay 2R.",
    proposal: "Keep the 2R minimum. Only consider a deeper target after a confirmed breakdown retest.",
    example: "An unbroken nearer support still blocks the trade. A broken and retested level may use the next support.",
    benefits: "Preserves discipline while allowing continuation after a real break.",
    risks: "A false break can target through live support.",
    backtest: "Compare rejected 2R cases against later MAE before any rule change.",
    outOfSample: "Not run.",
    paper: "Not available.",
  },
};

export function research(analyses: MissAnalysis[]): ResearchFinding[] {
  const counts = new Map<string, number>();
  for (const a of analyses) {
    if (a.classification === "CORRECT_REJECTION" || a.classification === "SCANNER_NOT_EVALUATED") continue;
    counts.set(a.classification, (counts.get(a.classification) ?? 0) + 1);
  }
  const findings: ResearchFinding[] = [];
  for (const [reason, count] of counts) {
    if (count < 3) continue;
    const template = IMPROVEMENTS[reason];
    if (!template) continue;
    findings.push({ ...template, evidenceCount: count });
  }
  return findings;
}

export function toRecommendations(findings: ResearchFinding[], versionPrefix = "intel"): Recommendation[] {
  return findings.map((f, i) => ({
    version: `${versionPrefix}-${i + 1}`,
    problem: f.problem,
    proposal: f.proposal,
    evidenceCount: f.evidenceCount,
    status: "pending" as const,
    source: "strategy-research",
  }));
}
