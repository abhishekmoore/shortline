import { BaseAgent } from "./base.js";
import { logger } from "../logger.js";

export class TechnicalShortAgent extends BaseAgent {
  name = "TechnicalShort";

  async run(input?: any) {
    // Expects scanner output or candidate
    if (!input || !input.ema20 || !input.ema50) {
      return { decision: "WAIT", reason: "INSUFFICIENT_DATA" };
    }

    const bearishStructure = input.ema20 < input.ema50 && (input.rsi14 ?? 50) < 45;
    const decision = bearishStructure ? "SHORT" : "WAIT";

    logger.info({ symbol: input.symbol, decision }, "TechnicalShort evaluated");
    return { decision, symbol: input.symbol, score: input.score };
  }
}
