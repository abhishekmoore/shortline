import express from "express";
import pino from "pino";
import { config } from "./config.js";
import { DeltaReadClient } from "./delta-client.js";
import { evaluateMarket } from "./pipeline.js";
import { Store } from "./store.js";
const log=pino({level:config.LOG_LEVEL});
const app=express();const delta=new DeltaReadClient();const store=new Store();
let running=false,lastScanAt:string|null=null,lastError:string|null=null;
app.get("/health",(_req,res)=>res.json({ok:true,service:"delta-scalper-ai",mode:config.TRADING_MODE,execution:"DISABLED",marginMode:config.MARGIN_MODE,maxOpenPositions:config.MAX_OPEN_POSITIONS,running,lastScanAt,lastError,positionLock:store.status()}));
app.post("/control/start",(_req,res)=>{running=true;res.json({ok:true,running,execution:"DISABLED"});});
app.post("/control/stop",(_req,res)=>{running=false;res.json({ok:true,running,openPositionManagement:"NOT_IMPLEMENTED"});});
app.get("/reports/latest",(_req,res)=>{const row=store.db.prepare("SELECT * FROM scans ORDER BY id DESC LIMIT 1").get();res.json(row??null);});
async function scan(){
 if(!running)return;
 try{
  const [products,tickers]=await Promise.all([delta.products(),delta.tickers()]);
  const tickerMap=new Map(tickers.map((t:any)=>[String(t.symbol),t]));
  const eligible=products.filter((p:any)=>p.contract_type?.toLowerCase().includes("perpetual")&&p.state==="live"&&!config.EXCLUDED_SYMBOLS.includes(String(p.symbol).toUpperCase()));
  for(const product of eligible.slice(0,30)){
   const ticker=tickerMap.get(String(product.symbol));if(!ticker)continue;
   const packet=await delta.packet(product,ticker);
   const report=evaluateMarket(packet,0,0,false);
   store.save(packet.symbol,report.decision,report);
  }
  lastScanAt=new Date().toISOString();lastError=null;
 }catch(err){lastError=err instanceof Error?err.message:"SCAN_FAILED";log.error({err:lastError},"scan failed");}
}
setInterval(()=>{void scan();},config.SCAN_INTERVAL_MS);
app.listen(config.APP_PORT,()=>log.info({port:config.APP_PORT,mode:config.TRADING_MODE},"Delta Scalper AI listening; order execution disabled"));
