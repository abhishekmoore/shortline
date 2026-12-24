import type { AgentFinding, Candidate, MarketPacket, Side } from "./types.js";

const finding=<T>(agent:string,output:T,reasons:string[]=[]):AgentFinding<T>=>({agent,ok:true,output,reasons});
const ema=(values:number[],period:number)=>{if(values.length<period)return null;const k=2/(period+1);let v=values.slice(0,period).reduce((a,b)=>a+b,0)/period;for(const x of values.slice(period))v=x*k+v*(1-k);return v;};
const mean=(v:number[])=>v.length?v.reduce((a,b)=>a+b,0)/v.length:0;
const atr=(bars:MarketPacket["candles5m"],period=14)=>{if(bars.length<period+1)return null;const tr=bars.slice(1).map((c,i)=>Math.max(c.high-c.low,Math.abs(c.high-bars[i].close),Math.abs(c.low-bars[i].close)));return mean(tr.slice(-period));};

export class ScoutAgent {
 run(p:MarketPacket){const spread=((p.ask-p.bid)/Math.max(p.mark,1e-12))*10000;const valid=p.bid>0&&p.ask>=p.bid&&p.mark>0&&p.volume24h>0&&p.candles1m.length>=25&&p.candles5m.length>=30;return finding("SCOUT",{eligible:valid&&spread<=18,spreadBps:spread,volume24h:p.volume24h,dataQuality:valid?"OK":"INCOMPLETE"},valid?[]:["MARKET_DATA_OR_LIQUIDITY_INVALID"]);}
}
export class NewsAgent {
 run(_p:MarketPacket){return finding("NEWS",{status:"UNAVAILABLE",positiveEvents:[],negativeEvents:[],unverifiedClaims:[],filter:"NEUTRAL_NO_EXTERNAL_FEED"},["NEWS_FEED_NOT_CONFIGURED"]);}
}
export class SentimentAgent {
 run(p:MarketPacket){const closes=p.candles1m.slice(-20).map(c=>c.close);const drift=closes.length>1?(closes.at(-1)!/closes[0]-1)*100:0;return finding("SENTIMENT",{sentiment:drift>0.15?"BULLISH":drift< -0.15?"BEARISH":"NEUTRAL",score:Math.max(-100,Math.min(100,drift*100)),source:"PRICE_PROXY_ONLY"},["NO_SOCIAL_SENTIMENT_PROVIDER"]);}
}
export class ChartsAgent {
 run(p:MarketPacket):AgentFinding<Candidate|null>{
  const m1=p.candles1m,m5=p.candles5m,m15=p.candles15m;
  if(m1.length<25||m5.length<30||m15.length<10)return finding("CHARTS",null,["INSUFFICIENT_CANDLES"]);
  const closes5=m5.map(c=>c.close),closes15=m15.map(c=>c.close),fast=ema(closes5,9),slow=ema(closes5,21),regime=ema(closes15,8);
  const a=atr(m5);if(!fast||!slow||!regime||!a||a<=0)return finding("CHARTS",null,["INDICATORS_UNAVAILABLE"]);
  const last=m1.at(-1)!,prev=m1.at(-2)!,high=Math.max(...m1.slice(-12,-1).map(c=>c.high)),low=Math.min(...m1.slice(-12,-1).map(c=>c.low));
  let side:Side|null=null;
  if(fast<slow&&p.mark<regime&&last.close<prev.low&&last.close<low)side="SHORT";
  if(fast>slow&&p.mark>regime&&last.close>prev.high&&last.close>high)side="LONG";
  if(!side)return finding("CHARTS",null,["NO_CONFIRMED_BREAKOUT"]);
  const entry=side==="LONG"?p.ask:p.bid,stop=side==="LONG"?Math.max(last.high,entry+a*1.2):Math.min(last.low,entry-a*1.2);
  const risk=Math.abs(stop-entry);const target=side==="LONG"?entry+risk*1.5:entry-risk*1.5;
  if(risk<=0||target<=0)return finding("CHARTS",null,["INVALID_PROTECTIVE_LEVELS"]);
  const age=(Date.now()-last.time*1000)/1000;
  const candidate:Candidate={symbol:p.symbol,productId:p.productId,side,score:70,entry,stop,target,spreadBps:((p.ask-p.bid)/p.mark)*10000,dataAgeSeconds:age,reasons:["5M_EMA_REGIME","15M_DIRECTION_FILTER","1M_CLOSED_CANDLE_BREAKOUT"],invalidation:["5M_REGIME_REVERSAL","STOP_LOSS_TRIGGERED"]};
  return finding("CHARTS",candidate);
 }
}
