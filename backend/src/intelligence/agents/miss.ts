import { analyzeShortSetup } from "../../execution/setup.js";
import { atr, ema, rsi } from "../indicators.js";
import type { Candle, Classification, MissAnalysis, Opportunity } from "../types.js";
import { earliestEntryIndex } from "./hunter.js";

const KNOWN: Classification[] = ["NO_VALID_SHORT_SETUP", "TARGET_BLOCKED_BY_SUPPORT", "STOP_TOO_WIDE", "NET_RR_BELOW_2", "NO_REALISTIC_SUPPORT"];

export function analyseMiss(opportunity: Opportunity, candles: Candle[], scannerReason?: string | null): MissAnalysis {
  if (!candles.length) {
    return blank(opportunity, "SCANNER_NOT_EVALUATED", "No candle history was available, so the scanner decision cannot be reconstructed.");
  }
  const entryIndex = earliestEntryIndex(candles, opportunity.highTime);
  if (entryIndex < 0 || entryIndex < 50) {
    return blank(opportunity, "SCANNER_NOT_EVALUATED", "Not enough candles were available at the earliest realistic entry to evaluate a setup.");
  }
  const known = candles.slice(0, entryIndex + 1);
  const entryCandle = known[known.length - 1];
  const setup = analyzeShortSetup({
    symbol: opportunity.symbol,
    candles15m: known,
    bid: entryCandle.close,
    ask: entryCandle.close * 1.0002,
    mark: entryCandle.close,
    tick: 0.0001,
    nowSec: entryCandle.time,
  });
  const later = candles.slice(entryIndex + 1);
  const mfe = later.length ? ((entryCandle.close - Math.min(...later.map((c) => c.low))) / entryCandle.close) * 100 : null;
  const mae = later.length ? ((Math.max(...later.map((c) => c.high)) - entryCandle.close) / entryCandle.close) * 100 : null;
  const closes = known.map((c) => c.close);
  const reason = scannerReason || (setup.ok ? "QUALIFIED" : setup.reason);
  let classification: Classification = "UNKNOWN";
  if (setup.ok) classification = mfe !== null && mfe >= opportunity.threshold ? "ENTRY_MISSED" : "LATE_DETECTION";
  else if (KNOWN.includes(reason as Classification)) classification = reason as Classification;
  else if (reason === "INSUFFICIENT_15M_DATA" || reason === "STALE_MARKET_DATA") classification = "SCANNER_NOT_EVALUATED";
  else if (reason === "EXTENDED_MOVE") classification = "LATE_DETECTION";
  if (!setup.ok && mae !== null && setup.telemetry.stopLoss && mae >= ((setup.telemetry.stopLoss - entryCandle.close) / entryCandle.close) * 100) {
    classification = "CORRECT_REJECTION";
  }
  const volume = entryCandle.volume ?? opportunity.volume;
  if (volume !== null && volume < 1000) classification = "INSUFFICIENT_VOLUME";
  return {
    symbol: opportunity.symbol,
    classification,
    scannerDecision: setup.ok ? "QUALIFIED" : "REJECTED",
    rejectionReason: setup.ok ? "QUALIFIED" : reason,
    entry: setup.telemetry.entry,
    stopLoss: setup.telemetry.stopLoss,
    target: setup.telemetry.takeProfit,
    netRR: setup.telemetry.netRR,
    rsi: rsi(closes),
    ema20: ema(closes, 20),
    ema50: ema(closes, 50),
    atr: atr(known),
    support: setup.telemetry.support,
    resistance: setup.telemetry.resistance,
    mfePct: mfe === null ? null : Number(mfe.toFixed(2)),
    maePct: mae === null ? null : Number(mae.toFixed(2)),
    explanation: explain(opportunity, classification, reason, setup.ok),
    evidence: { knowableCandles: known.length, subsequentCandles: later.length, setupType: setup.telemetry.setupType, scannerReason: scannerReason ?? null },
  };
}

function explain(o: Opportunity, classification: Classification, reason: string, qualified: boolean): string {
  if (classification === "CORRECT_REJECTION") return `${o.symbol} fell ${o.movePct}%, but the stop would have been hit. The rejection was correct on the data available at entry.`;
  if (classification === "ENTRY_MISSED") return `${o.symbol} had a qualified short at the earliest bearish close and then moved ${o.movePct}% in favour. The setup was knowable without using later prices.`;
  if (classification === "LATE_DETECTION") return `${o.symbol} was already extended or only became clear after the move. Entering at the first bearish close was late.`;
  if (classification === "SCANNER_NOT_EVALUATED") return `${o.symbol} could not be evaluated because the scanner did not have enough data at that time.`;
  return `${o.symbol} was rejected as ${reason}. This is a reconstructed decision from candles available at the entry timestamp, not a hindsight trade.`;
}

function blank(o: Opportunity, classification: Classification, explanation: string): MissAnalysis {
  return { symbol: o.symbol, classification, scannerDecision: "NOT_EVALUATED", rejectionReason: classification, entry: null, stopLoss: null, target: null, netRR: null, rsi: null, ema20: null, ema50: null, atr: null, support: null, resistance: null, mfePct: null, maePct: null, explanation, evidence: { dataAvailable: false } };
}
