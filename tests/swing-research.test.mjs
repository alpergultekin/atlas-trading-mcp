import test from "node:test";
import assert from "node:assert/strict";
import { technicalPlan, loadSwingResearch, researchCouncil } from "../packages/core/swing-research.mjs";
import { marketClock, marketSession, dueSlot, normalizeSchedule } from "../packages/core/research-schedule.mjs";
import { configuredLocalProvider } from "../packages/core/local-model.mjs";

const bars=Array.from({length:220},(_,i)=>({time:new Date(Date.UTC(2025,0,i+1)).toISOString(),open:100+i/5,high:102+i/5,low:98+i/5,close:100+i/5,volume:1000}));
test("technical plan reports daily indicators and rejects insufficient data",()=>{
  const partial=technicalPlan(bars.slice(0,20),{price:110});
  assert.equal(partial.partial,true);assert.equal(partial.sma50,null);assert.equal(partial.stance,"wait");
  const plan=technicalPlan(bars,{price:144,source:"test",time:"2026-01-01"});
  assert.equal(plan.trend,"up");assert.equal(plan.volumeChangePct,0);assert.ok(plan.sma200>0);
  assert.equal(plan.stance,"wait"); // No confirmed pivot support or resistance in a monotonic series.
});
test("volume excludes the last bar from its comparison average",()=>{
  const copy=structuredClone(bars);copy.at(-1).volume=1500;
  assert.equal(technicalPlan(copy,{price:144}).volumeChangePct,50);
});
test("research requires independent provider quorum",async()=>{
  const providers=["a","b","c","d"].map((id,i)=>({providerId:id,model:id,run:async()=>{if(i>1)throw Error("offline");return {symbol:"SOXL",action:"BUY",rationale:"A test rationale",confidence:.8,evidence:["price"]}}}));
  const r=await researchCouncil({symbol:"SOXL"},providers);
  assert.equal(r.status,"insufficient_providers");assert.equal(r.action,"HOLD");
});
test("market schedule handles New York daylight saving, holidays and early close",()=>{
  assert.equal(marketClock(new Date("2026-07-07T14:15:00Z")).minute,615);
  assert.equal(marketClock(new Date("2026-12-21T15:15:00Z")).minute,615);
  assert.equal(marketSession("2026-12-25").open,false);
  assert.equal(marketSession("2026-11-27").early,true);
  assert.equal(dueSlot(new Date("2026-11-27T17:30:00Z"),{enabled:true,frequency:2}),"2026-11-27/750");
  assert.equal(dueSlot(new Date("2026-12-21T15:15:00Z"),{enabled:false,frequency:1}),null);
  assert.equal(normalizeSchedule({frequency:99}).frequency,1);
});
test("local model is opt-in and never downloads a model",async()=>{
  assert.equal(await configuredLocalProvider({}),null);
  const calls=[];
  const provider=await configuredLocalProvider({ATLAS_OLLAMA_MODEL:"qwen3:8b"},async url=>{calls.push(url);return {ok:true,json:async()=>({models:[]})}});
  assert.equal(provider,null);assert.deepEqual(calls,["http://127.0.0.1:11434/api/tags"]);
});
test("history loader rejects mismatched instruments",async()=>{
  await assert.rejects(loadSwingResearch("SOXL",{fetcher:async()=>({ok:true,json:async()=>({chart:{result:[{meta:{symbol:"OTHER",currency:"USD"}}]}})})}),/doğrulanamadı/);
});

test("nearby levels exclude distant historical extremes and stop follows support",async()=>{
  const {structuralLevels,positionContext}=await import("../packages/core/swing-research.mjs");
  const candles=Array.from({length:21},(_,i)=>({open:100,high:105+i%5,low:95-i%4,close:100,volume:100}));
  candles[0].low=30;candles[0].high=250;
  const levels=structuralLevels(candles,100,3);
  assert.ok(levels.supports.every(v=>v>75));assert.ok(levels.resistances.every(v=>v<125));
  const plan=technicalPlan(candles,{price:100});
  assert.ok(Math.abs(plan.stop-(plan.supports[0]-0.5*plan.atr))<0.02);
  const pos=positionContext(plan,{averageCost:80},{capturedAt:"2026-12-21T00:00:00Z",stale:true});
  assert.equal(pos.priceReturnPct,25);assert.equal(pos.stale,true);assert.ok(pos.stopReturnPct>0);
  assert.equal(positionContext(plan,{averageCost:null}),null);
});
