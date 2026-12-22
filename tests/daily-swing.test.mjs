import test from "node:test";
import assert from "node:assert/strict";
import {aggregateSwingBars,trendIndicators,dailySwingAnalysis,expectedSessionDate,loadDailySwing} from "../packages/core/daily-swing.mjs";
import {simulateStrategy,STRATEGIES,markSessionEnds} from "../packages/core/paper-strategies.mjs";

const risk={capital:1000,maxOrderValue:250,maxDailyLossPercent:3,stopLossPercent:3};
function series(){
  const timestamp=[],open=[],high=[],low=[],close=[],volume=[];
  for(let i=0;i<26;i++){
    timestamp.push(Date.parse("2026-12-18T14:30:00Z")/1000+i*900);
    open.push(100+i*.2);high.push(101+i*.2);low.push(99+i*.2);close.push(100.2+i*.2);volume.push(1000);
  }
  return {timestamp,indicators:{quote:[{open,high,low,close,volume}]}};
}
test("only complete regular session bars are aggregated",()=>{
  const s=series(),now=Date.parse("2026-12-18T21:00:00Z");
  assert.equal(aggregateSwingBars(s,15,now).length,26);
  assert.equal(aggregateSwingBars(s,60,now).length,6);
  assert.equal(aggregateSwingBars(s,15,now-1).length,25);
  s.timestamp.splice(1,1);
  assert.equal(aggregateSwingBars(s,60,now).length,5);
});
test("six candle analysis reports missing indicators and stale data",()=>{
  const bars=aggregateSwingBars(series(),15,Date.parse("2026-12-18T21:00:00Z"));
  const r=dailySwingAnalysis(bars,15,Date.parse("2026-12-18T21:00:00Z"));
  assert.equal(r.candles.length,6);assert.equal(r.fresh,true);assert.equal(r.up,6);
  assert.equal(r.adx14,null);assert.equal(r.direction,"mixed");
  assert.equal(dailySwingAnalysis(bars.slice(0,-2),15,Date.parse("2026-12-18T21:00:00Z")).direction,"stale");
  assert.equal(expectedSessionDate(60,Date.parse("2026-12-21T13:00:00Z")),"2026-12-18");
});
test("Wilder ADX and EMA have expected directional behavior",()=>{
  const bars=Array.from({length:60},(_,i)=>({open:100+i,high:102+i,low:99+i,close:101+i,volume:100}));
  const t=trendIndicators(bars);
  assert.equal(t.adx14,100);assert.ok(t.plusDI>t.minusDI);assert.ok(t.ema20<bars.at(-1).close);
});
test("rejects invalid symbols before network access",async()=>{
  await assert.rejects(loadDailySwing("../bad",15,{fetcher:()=>{throw Error("network")}}),/Geçersiz/);
});
test("paper methods respect independent cash and order limits",()=>{
  const bars=[];
  for(let d=0;d<5;d++){
    const date="2026-12-"+String(14+d);
    for(let i=0;i<26;i++){
      const time=new Date(Date.parse(date+"T14:30:00Z")+i*900000).toISOString();
      const end=new Date(Date.parse(time)+900000).toISOString(),c=100+Math.sin(i*.8)*3+d;
      bars.push({date,time,end,open:c,high:c+1,low:c-1,close:c+.2,volume:1000});
    }
  }
  const marked=markSessionEnds(bars);
  for(const method of STRATEGIES){
    const r=simulateStrategy(marked,method,risk);
    assert.ok(Number.isFinite(r.equity));assert.equal(r.openPosition,null);
    assert.ok(r.trades.every(t=>t.price>0&&t.quantity>0));
  }
  assert.throws(()=>simulateStrategy(marked,"unknown",risk),/Geçersiz/);
  assert.throws(()=>simulateStrategy(marked,"vwap",{...risk,maxOrderValue:2000}));
});
test("sweep fills on the next bar and stop wins ambiguous candles",()=>{
  const bars=[];
  for(const date of ["2026-12-17","2026-12-18"]){
    for(let i=0;i<26;i++){
      const time=new Date(Date.parse(date+"T14:30:00Z")+i*900000).toISOString(),end=new Date(Date.parse(time)+900000).toISOString();
      let b={date,time,end,open:100,high:101,low:99,close:100,volume:1000};
      if(date==="2026-12-18"&&i===0)b={...b,low:98,close:100.5};
      if(date==="2026-12-18"&&i===1)b={...b,open:100.5,high:120,low:90,close:100};
      bars.push(b);
    }
  }
  const r=simulateStrategy(markSessionEnds(bars),"sweep",risk,{feeBps:0,slippageBps:0});
  assert.equal(r.trades[0].side,"buy");assert.equal(r.trades[0].time,bars[27].time);
  assert.equal(r.trades[1].reason,"stop");assert.ok(r.trades[1].pnl<0);
  assert.ok(r.trades[0].quantity*r.trades[0].price<=risk.maxOrderValue);
});
