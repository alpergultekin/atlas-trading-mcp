import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {simulateParallel,createPaperParallelService} from "../packages/core/paper-parallel.mjs";

test("parallel comparison uses independent ORB and VWAP accounts",()=>{
  const risk={capital:500,maxOrderValue:100,maxDailyLossPercent:3,stopLossPercent:3};
  const results=simulateParallel([],risk);
  assert.deepEqual(results.map(x=>x.method),["orb","vwap"]);
  assert.deepEqual(results.map(x=>x.equity),[500,500]);
  assert.notEqual(results[0].trades,results[1].trades);
});
test("parallel service rejects invalid risk before starting",async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"atlas-parallel-test-"));
  const previous=process.env.ATLAS_TRADING_HOME;process.env.ATLAS_TRADING_HOME=dir;
  try{
    const s=createPaperParallelService();
    await assert.rejects(s.start({risk:{capital:100,maxOrderValue:200}}));
    assert.equal((await s.status()).config.enabled,false);s.stop();
  }finally{
    if(previous===undefined)delete process.env.ATLAS_TRADING_HOME;else process.env.ATLAS_TRADING_HOME=previous;
    await fs.rm(dir,{recursive:true,force:true});
  }
});
