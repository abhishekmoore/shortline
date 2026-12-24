import { describe,it,expect } from "vitest";
import { riskGate } from "./risk.js";
import type { Candidate } from "./types.js";

const candidate:Candidate={symbol:"SOLUSD",productId:1,side:"LONG",score:70,entry:100,stop:98,target:103,spreadBps:5,dataAgeSeconds:1,reasons:[],invalidation:[]};
describe("risk gate",()=>{
 it("rejects absent candidate",()=>expect(riskGate(null,100,0,true).status).toBe("REJECT"));
 it("rejects any existing open position",()=>expect(riskGate(candidate,100,1,true).flags).toContain("POSITION_ALREADY_OPEN"));
 it("rejects unverified isolated mode",()=>expect(riskGate(candidate,100,0,false).flags).toContain("ACCOUNT_NOT_VERIFIED_ISOLATED"));
 it("rejects stale data",()=>expect(riskGate({...candidate,dataAgeSeconds:999},100,0,true).flags).toContain("STALE_MARKET_DATA"));
 it("approves structurally valid candidate only when all preconditions are known",()=>expect(riskGate(candidate,100,0,true).status).toBe("APPROVE"));
 it("rejects invalid long stop placement",()=>expect(riskGate({...candidate,stop:101},100,0,true).flags).toContain("LONG_LEVELS_INVALID"));
 it("rejects invalid short target placement",()=>expect(riskGate({...candidate,side:"SHORT",stop:102,target:101},100,0,true).flags).toContain("SHORT_LEVELS_INVALID"));
});
