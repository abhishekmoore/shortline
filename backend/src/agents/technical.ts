import { BaseAgent } from "./base.js";

export class TechnicalShortAgent extends BaseAgent {
  name = "TechnicalShort";

  async run(input?: any) {
    this.begin("evaluating bearish structure", input?.symbol);
    if (!input || !input.ema20 || !input.ema50) {
      const result = { decision: "WAIT", reason: "INSUFFICIENT_DATA", symbol: input?.symbol };
      this.complete(result, "WAIT — insufficient data", input?.symbol);
      return result;
    }
    const bearishStructure = input.ema20 < input.ema50 && (input.rsi14 ?? 50) < 45;
    const decision = bearishStructure ? "SHORT" : "WAIT";
    const result = { decision, symbol: input.symbol, score: input.score, reason: bearishStructure ? "EMA20_BELOW_EMA50_RSI_LT_45" : "STRUCTURE_NOT_BEARISH" };
    this.complete(result, `${decision} ${input.symbol}`, input.symbol);
    return result;
  }
}
