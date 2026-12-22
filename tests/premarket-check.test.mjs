import test from "node:test";
import assert from "node:assert/strict";
import {summarizePremarket} from "../packages/core/premarket-check.mjs";
const start=Date.parse("2026-12-21T09:00:00Z");
function fixture(volume=0){
  const timestamps=Array.from({length:8},(_,i)=>(start+i*60000)/1000);
  return {meta:{symbol:"SOXL",currency:"USD",regularMarketPrice:45},timestamp:timestamps,
    indicators:{quote:[{open:Array(8).fill(45),high:Array(8).fill(46),low:Array(8).fill(44),close:Array(8).fill(45.5),volume:Array(8).fill(volume)}]}};
}
test("zero volume does not confirm a paper entry",()=>{
 const r=summarizePremarket(fixture(),start+8*60000);
 assert.equal(r.volume,null);assert.match(r.decision,/beklemede/);assert.equal(r.openingRange.high,46);
});
test("unfinished and future candles do not enter completed indicators",()=>{
 const r=summarizePremarket(fixture(10),start+6*60000+1000);
 assert.equal(r.completed,6);assert.equal(r.volume,60);assert.equal(r.recentSixChangePct>0,true);
});
test("reject wrong instrument and closed session",()=>{
 assert.throws(()=>summarizePremarket({...fixture(),meta:{symbol:"SOXS"}},start));
 assert.equal(summarizePremarket(fixture(),start+6*3600000).status,"outside");
});
