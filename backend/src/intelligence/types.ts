export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export type Classification =
  | "LATE_DETECTION"
  | "NO_VALID_SHORT_SETUP"
  | "TARGET_BLOCKED_BY_SUPPORT"
  | "STOP_TOO_WIDE"
  | "NET_RR_BELOW_2"
  | "NO_REALISTIC_SUPPORT"
  | "NO_CONFIRMATION"
  | "LOW_LIQUIDITY"
  | "INSUFFICIENT_VOLUME"
  | "SCANNER_NOT_EVALUATED"
  | "ENTRY_MISSED"
  | "CORRECT_REJECTION"
  | "UNKNOWN";

export interface Opportunity {
  symbol: string;
  threshold: number;
  movePct: number;
  highTime: number;
  highPrice: number;
  detectTime: number;
  detectPrice: number;
  volume: number | null;
  dataAvailable: boolean;
}

export interface MissAnalysis {
  symbol: string;
  classification: Classification;
  scannerDecision: string;
  rejectionReason: string;
  entry: number | null;
  stopLoss: number | null;
  target: number | null;
  netRR: number | null;
  rsi: number | null;
  ema20: number | null;
  ema50: number | null;
  atr: number | null;
  support: number | null;
  resistance: number | null;
  mfePct: number | null;
  maePct: number | null;
  explanation: string;
  evidence: Record<string, unknown>;
}

export interface ResearchFinding {
  problem: string;
  evidenceCount: number;
  proposal: string;
  example: string;
  benefits: string;
  risks: string;
  backtest: string;
  outOfSample: string;
  paper: string;
}

export interface Recommendation {
  version: string;
  problem: string;
  proposal: string;
  evidenceCount: number;
  status: "pending" | "approved" | "rejected";
  source: string;
}
