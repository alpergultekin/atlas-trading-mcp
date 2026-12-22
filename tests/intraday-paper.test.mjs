import test from "node:test";
import assert from "node:assert/strict";
import {simulateFiveMinute,parseFiveMinute,validateBars} from "../packages/core/intraday-paper.mjs";
const start=Date.parse("2026-12-21T14:30:00Z");
const risk={capital:100,maxOrderValue:80,maxDailyLossPercent:3,stopLossPercent:3};
function bars(){
  const values=[
    [100,101,99,100,100],[100,101,99.5,100,100],[100,101,99.5,100,100],
    [100,103,100,102,200],[102,102,100.9,101.5,150],[101.5,105,101.4,104,200],
    [104,104,99.5,100,100],[100,103,100,102,200],[102,102,100.9,101.5,150],[101.5,105,101.4,104,200]
  ];
  return values.map(([open,high,low,close,volume],i)=>({date:"2026-12-21",time:new Date(start+i*300000).toISOString(),
    end:new Date(start+(i+1)*300000).toISOString(),open,high,low,close,volume,sessionEnd:false}));
}
test("ORB can reenter in the same session and respects order size",()=>{
 const r=simulateFiveMinute(bars(),"orb5",risk,{feeBps:0,slippageBps:0});
 assert.equal(r.closedTrades,2);assert.equal(r.openPosition,null);
 assert.ok(r.trades.filter(t=>t.side==="buy").every(t=>t.quantity*t.price<=80.01));
});
test("signals fill only on a later bar and loss limit caps risk",()=>{
 const r=simulateFiveMinute(bars(),"orb5",risk,{feeBps:2,slippageBps:5});
 assert.equal(r.trades[0].time,bars()[5].time);
 assert.ok(r.trades[0].quantity>0);assert.throws(()=>simulateFiveMinute(bars(),"orb5",{...risk,maxOrderValue:101}));
});
test("stop wins when target and stop both touch",()=>{
 const b=bars().slice(0,6);b[5].low=95;
 const r=simulateFiveMinute(b,"orb5",risk,{feeBps:0,slippageBps:0});
 assert.equal(r.trades.at(-1).reason,"stop");
});
test("missing bars are rejected and incomplete bars excluded",()=>{
 const b=bars();assert.throws(()=>validateBars([b[0],b[2]]));
 const s={meta:{symbol:"SOXL",currency:"USD",dataGranularity:"5m"},timestamp:[start/1000,(start+300000)/1000],
   indicators:{quote:[{open:[100,100],high:[101,101],low:[99,99],close:[100,100],volume:[100,100]}]}};
 assert.equal(parseFiveMinute(s,start+300000).length,1);
});

test("paper service persists independent session and can be stopped",async()=>{
 const {createIntradayPaperService}=await import("../packages/core/intraday-paper-service.mjs");
 const fs=await import("node:fs/promises"),os=await import("node:os"),path=await import("node:path");
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),"atlas-intraday-test-")),old=process.env.ATLAS_TRADING_HOME;
 process.env.ATLAS_TRADING_HOME=dir;
 try{
   const history=[];
   for(const date of ["2026-12-17","2026-12-18"]){
     const base=Date.parse(date+"T14:30:00Z");
     for(let i=0;i<78;i++)history.push({date,time:new Date(base+i*300000).toISOString(),
       end:new Date(base+(i+1)*300000).toISOString(),open:100,high:101,low:99,close:100,volume:100,sessionEnd:i===77});
   }
   const service=createIntradayPaperService({loader:async()=>history});
   await service.start({risk,feeBps:2,slippageBps:5});
   const state=await service.status();
   assert.equal(state.config.enabled,true);assert.equal(state.baseline.sessions,2);
   await assert.rejects(service.start({risk}));
   const restored=createIntradayPaperService();
   assert.equal((await restored.status()).config.enabled,true);
   await restored.stopSession();assert.equal((await restored.status()).config.enabled,false);
   service.stop();restored.stop();
 }finally{
   if(old===undefined)delete process.env.ATLAS_TRADING_HOME;else process.env.ATLAS_TRADING_HOME=old;
   await fs.rm(dir,{recursive:true,force:true});
 }
});
