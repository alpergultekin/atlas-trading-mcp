import test from "node:test";
import assert from "node:assert/strict";
import {atlasObservations,regularAtlasBars,extendedAtlasBars,loadAtlasObservations} from "../packages/core/atlas-observations.mjs";

const bucket=(iso,fields={})=>{
  const t=Date.parse(iso);
  return {source:"midas-atlas-visible-chart",symbol:"SOXL",interval:"5m",currency:"USD",
    bucket:new Date(t).toISOString(),capturedAt:new Date(t+290000).toISOString(),
    open:100,high:102,low:99,close:101,volume:1000,...fields};
};
test("Atlas archive accepts only final-minute, completed five-minute observations",()=>{
  const start=Date.parse("2026-12-21T09:30:00-05:00");
  const now=start+20*60000;
  const valid=bucket(new Date(start).toISOString());
  const early={...bucket(new Date(start+300000).toISOString()),capturedAt:new Date(start+300001).toISOString()};
  const future=bucket(new Date(start+1200000).toISOString());
  const mixed={...valid,symbol:"SOXS"};
  const bars=atlasObservations([valid,early,future,mixed], "SOXL", now);
  assert.equal(bars.length,1);
  assert.equal(bars[0].minute,570);
});
test("regular Atlas aggregation keeps a continuous current-session prefix only",()=>{
  const start=Date.parse("2026-12-21T09:30:00-05:00");
  const observations=atlasObservations(Array.from({length:6},(_,i)=>bucket(new Date(start+i*300000).toISOString())),
    "SOXL",start+40*60000);
  const bars=regularAtlasBars(observations,15,start+40*60000);
  assert.equal(bars.length,2);
  assert.equal(bars[0].volume,3000);
  const gap=regularAtlasBars(observations.filter(x=>x.minute!==575),15,start+40*60000);
  assert.equal(gap.length,0);
});
test("extended Atlas bars keep pre-market five-minute observations",()=>{
  const start=Date.parse("2026-12-21T04:00:00-05:00");
  const observations=atlasObservations(Array.from({length:6},(_,i)=>bucket(new Date(start+i*300000).toISOString())),
    "SOXL",start+40*60000);
  assert.equal(regularAtlasBars(observations,5,start+40*60000).length,0);
  const bars=extendedAtlasBars(observations,5,start+40*60000);
  assert.equal(bars.length,6);
  assert.equal(bars[0].minute,240);
});
test("Atlas archive loader is local-only and returns no invented observations",async()=>{
  const rows=await loadAtlasObservations("SOXL",{now:Date.now(),reader:async(_name,fallback)=>fallback});
  assert.deepEqual(rows,[]);
});
