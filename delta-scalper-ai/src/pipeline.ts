import { ScoutAgent,NewsAgent,SentimentAgent,ChartsAgent } from "./agents.js";
import { riskGate } from "./risk.js";
import type { MarketPacket } from "./types.js";
const scout=new ScoutAgent(),news=new NewsAgent(),sentiment=new SentimentAgent(),charts=new ChartsAgent();
export function evaluateMarket(packet:MarketPacket,equityUsd=0,openPositions=0,isolatedVerified=false){
 const findings=[scout.run(packet),news.run(packet),sentiment.run(packet),charts.run(packet)];
 const candidate=(findings[3].output as any) ?? null;
 const scoutOut=findings[0].output as any;
 const risk=riskGate(scoutOut.eligible?candidate:null,equityUsd,openPositions,isolatedVerified);
 const decision=risk.status==="APPROVE"?"SHADOW_LONG_OR_SHORT_CANDIDATE":"SKIP";
 return {at:new Date().toISOString(),symbol:packet.symbol,agents:findings,risk,decision,humanReviewRequired:true,execution:"DISABLED"};
}
