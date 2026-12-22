import test from "node:test";
import assert from "node:assert/strict";
import {riskProximity} from "../apps/dashboard/notifications.mjs";

test("near-stop alert triggers within half a percent and after a gap through stop",()=>{
  assert.equal(riskProximity(99.6,100,null)?.level,"stop");
  assert.equal(riskProximity(95,100,null)?.level,"stop");
  assert.equal(riskProximity(100.6,100,null),null);
});
test("near-target alert triggers within half a percent or after target",()=>{
  assert.equal(riskProximity(99.6,95,100)?.level,"target");
  assert.equal(riskProximity(99.6,95,100)?.level,"target");
  assert.equal(riskProximity(101,null,100)?.level,"target");
});
test("alert threshold rejects missing and invalid quotes",()=>{
  assert.equal(riskProximity(null,100,105),null);
  assert.equal(riskProximity(-1,100,105),null);
  assert.equal(riskProximity(103,100,105),null);
});

test("paper report alerts seed old trades and notify once for a newly observed trade",async()=>{
  const {watchPaperTrades}=await import("../apps/dashboard/notifications.mjs");
  const oldStorage=globalThis.localStorage,oldDocument=globalThis.document;
  const map=new Map();
  globalThis.localStorage={getItem:key=>map.get(key)||null,setItem:(key,value)=>map.set(key,value)};
  globalThis.document={querySelector:()=>null};
  try{
    const first={side:"buy",time:"2026-12-21T10:00:00Z",price:45,quantity:1,reason:"test"};
    const later={side:"sell",time:"2026-12-21T10:05:00Z",price:46,quantity:1,reason:"target"};
    watchPaperTrades("test","session-1",[{kind:"pre",method:"orb",trades:[first]}]);
    assert.equal(JSON.parse(map.get("atlas-trade-alerts-v1")||"[]").length,0);
    watchPaperTrades("test","session-1",[{kind:"pre",method:"orb",trades:[first,later]}]);
    assert.equal(JSON.parse(map.get("atlas-trade-alerts-v1")).length,1);
    watchPaperTrades("test","session-1",[{kind:"pre",method:"orb",trades:[first,later]}]);
    assert.equal(JSON.parse(map.get("atlas-trade-alerts-v1")).length,1);
  }finally{
    if(oldStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=oldStorage;
    if(oldDocument===undefined)delete globalThis.document;else globalThis.document=oldDocument;
  }
});
