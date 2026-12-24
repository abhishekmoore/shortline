export type Side = "LONG" | "SHORT";
export type Verdict = "APPROVE" | "REDUCE" | "REJECT";
export interface Candle { time:number; open:number; high:number; low:number; close:number; volume:number }
export interface MarketPacket {
  symbol:string; productId:number; bid:number; ask:number; mark:number; volume24h:number;
  candles1m:Candle[]; candles5m:Candle[]; candles15m:Candle[]; observedAt:number;
}
export interface AgentFinding<T=unknown> { agent:string; ok:boolean; output:T; reasons:string[] }
export interface Candidate {
  symbol:string; productId:number; side:Side; score:number; entry:number; stop:number; target:number;
  spreadBps:number; dataAgeSeconds:number; reasons:string[]; invalidation:string[];
}
export interface RiskDecision { status:Verdict; maxRiskUsd:number; maxMarginUsd:number; flags:string[]; reason:string }
