import { config } from "./config.js";
import type { Candidate, RiskDecision } from "./types.js";
export function riskGate(candidate:Candidate|null,equityUsd:number,openPositionCount:number,accountIsolated:boolean):RiskDecision {
 const flags:string[]=[];
 if(!candidate)flags.push("NO_CANDIDATE");
 if(!(equityUsd>0))flags.push("EQUITY_UNAVAILABLE");
 if(openPositionCount!==0)flags.push("POSITION_ALREADY_OPEN");
 if(!accountIsolated)flags.push("ACCOUNT_NOT_VERIFIED_ISOLATED");
 if(candidate && candidate.dataAgeSeconds>config.MARKET_DATA_STALE_SECONDS)flags.push("STALE_MARKET_DATA");
 if(candidate && candidate.spreadBps>18)flags.push("SPREAD_TOO_WIDE");
 if(candidate && (!Number.isFinite(candidate.stop)||!Number.isFinite(candidate.target)||candidate.entry<=0||candidate.stop<=0||candidate.target<=0))flags.push("INVALID_PROTECTION");
 if(candidate && candidate.side==="LONG" && !(candidate.stop<candidate.entry&&candidate.target>candidate.entry))flags.push("LONG_LEVELS_INVALID");
 if(candidate && candidate.side==="SHORT" && !(candidate.stop>candidate.entry&&candidate.target<candidate.entry))flags.push("SHORT_LEVELS_INVALID");
 const maxRiskUsd=equityUsd*config.MAX_RISK_PER_TRADE_FRACTION,maxMarginUsd=equityUsd*config.MAX_MARGIN_FRACTION;
 return {status:flags.length?"REJECT":"APPROVE",maxRiskUsd,maxMarginUsd,flags,reason:flags.length?flags.join(","):"RULES_PASSED"};
}
