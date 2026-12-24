import crypto from "node:crypto";
import { config } from "./config.js";
import type { Candle, MarketPacket } from "./types.js";

export class DeltaReadClient {
  private base=config.DELTA_API_BASE_URL.replace(/\/$/,"");
  private async get<T>(path:string, query?:Record<string,string|number>):Promise<T> {
    const qs=query ? "?" + new URLSearchParams(Object.entries(query).map(([k,v])=>[k,String(v)])).toString() : "";
    const headers:Record<string,string>={"Accept":"application/json","User-Agent":"delta-scalper-ai/0.1.0"};
    if(config.DELTA_API_KEY && config.DELTA_API_SECRET) {
      const timestamp=Math.floor(Date.now()/1000).toString();
      const signature=crypto.createHmac("sha256",config.DELTA_API_SECRET).update("GET"+timestamp+path+qs).digest("hex");
      headers["api-key"]=config.DELTA_API_KEY; headers.timestamp=timestamp; headers.signature=signature;
    }
    const response=await fetch(this.base+path+qs,{headers,signal:AbortSignal.timeout(7000)});
    const body:any=await response.json();
    if(!response.ok || body?.success===false) throw new Error("DELTA_READ_FAILED_"+response.status);
    return (body.result ?? body) as T;
  }
  products():Promise<any[]> { return this.get("/v2/products"); }
  tickers():Promise<any[]> { return this.get("/v2/tickers"); }
  candles(symbol:string,resolution:string,seconds:number):Promise<Candle[]> {
    const end=Math.floor(Date.now()/1000);
    return this.get<any>("/v2/history/candles",{symbol,resolution,start:end-seconds,end}).then(rows=>
      Array.isArray(rows)?rows.map((c:any)=>({time:Number(c.time),open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume)})).sort((a:Candle,b:Candle)=>a.time-b.time):[]);
  }
  async packet(product:any,ticker:any):Promise<MarketPacket> {
    const symbol=String(product.symbol);
    const [m1,m5,m15]=await Promise.all([this.candles(symbol,"1m",3*3600),this.candles(symbol,"5m",24*3600),this.candles(symbol,"15m",3*24*3600)]);
    return {symbol,productId:Number(product.id),bid:Number(ticker.best_bid),ask:Number(ticker.best_ask),mark:Number(ticker.mark_price||ticker.close),volume24h:Number(ticker.volume||ticker.turnover||0),candles1m:m1,candles5m:m5,candles15m:m15,observedAt:Date.now()};
  }
}
