import test from "node:test";
import assert from "node:assert/strict";
import {parseAtlasVisibleChart} from "../packages/core/atlas-chart-parser.mjs";
import {buildAtlasGroups,atlasWindow,simulateExtended} from "../packages/core/atlas-paper.mjs";
const now=Date.parse("2026-12-21T09:49:45Z");
const payload={schema:"atlas.visible-chart.v1",pageOrigin:"https://atlas.getmidas.com",symbol:"SOXL",
 interval:"5m",currency:"USD",capturedAt:new Date(now).toISOString(),price:"$46,15",
 open:"46,10",high:"46,27",low:"46,00",close:"46,15",volume:"160.30K"};
test("visible Atlas chart parses OHLC and volume without claiming exchange time",()=>{
 const x=parseAtlasVisibleChart(payload,now);
 assert.equal(x.close,46.15);assert.equal(x.volume,160300);assert.equal(x.sourceTimestamp,null);
 assert.equal(x.bucket,"2026-12-21T09:45:00.000Z");
});
test("rejects stale, foreign and mismatched chart data",()=>{
 assert.throws(()=>parseAtlasVisibleChart({...payload,pageOrigin:"https://example.com"},now));
 assert.throws(()=>parseAtlasVisibleChart(payload,now+121000));
 assert.throws(()=>parseAtlasVisibleChart({...payload,price:"$50,00"},now));
});
test("only completed observations from the last minute of their bucket are used",()=>{
 const x=parseAtlasVisibleChart(payload,now);
 const groups=buildAtlasGroups([x,{...x,bucket:"2026-12-21T09:50:00.000Z",capturedAt:"2026-12-21T09:50:20.000Z"}],
 "2026-12-21T09:45:00.000Z",Date.parse("2026-12-21T09:50:00Z"));
 assert.equal(groups.length,1);assert.equal(groups[0].kind,"pre");assert.equal(groups[0].bars.length,1);
 assert.equal(groups[0].contiguous,true);
 assert.equal(buildAtlasGroups([{...x,capturedAt:"2026-12-21T09:46:00.000Z"}],"2026-12-21T09:45:00Z",now).length,0);
});
test("extended windows separate pre, regular and post",()=>{
 const c={date:"2026-12-21"};
 assert.equal(atlasWindow({...c,minute:240}).kind,"pre");
 assert.equal(atlasWindow({...c,minute:570}).kind,"regular");
 assert.equal(atlasWindow({...c,minute:960}).kind,"post");
 assert.equal(atlasWindow({...c,minute:1200}),null);
});
test("price-based extended paper can enter and exit without crossing sessions",()=>{
 const start=Date.parse("2026-12-21T09:00:00Z");
 const vals=[[100,101,99,100,100],[100,101,99,100,100],[100,101,99,100,100],
 [100,103,100,102,200],[102,102,100.9,101.5,150],[101.5,105,101.4,104,200]];
 const bars=vals.map(([open,high,low,close,volume],i)=>({time:new Date(start+i*300000).toISOString(),
 end:new Date(start+(i+1)*300000).toISOString(),minute:240+i*5,open,high,low,close,volume}));
 const r=simulateExtended([{date:"2026-12-21",kind:"pre",start:240,end:570,bars,contiguous:true,complete:false}],
 "pre","breakout",{capital:100,maxOrderValue:80,maxDailyLossPercent:3,stopLossPercent:3},{feeBps:0,slippageBps:0});
 assert.equal(r.closedTrades,1);assert.equal(r.trades[0].time,bars[5].time);
});

test("fresh chart prices reach the shared Atlas quote API without refreshing stale watchlists",async()=>{
 const {mergeAtlasLiveQuotes}=await import("../packages/core/atlas-live-quotes.mjs");
 const chart=parseAtlasVisibleChart(payload,now);
 const stale={connected:false,stale:true,snapshot:{capturedAt:"2026-12-20T10:00:00Z",
   quotes:[{symbol:"MSFT",market:"US",currency:"USD",price:500}]}};
 const r=mergeAtlasLiveQuotes(stale,[chart],now);
 assert.equal(r.connected,true);assert.deepEqual(r.snapshot.quotes.map(q=>q.symbol),["SOXL"]);
 assert.equal(r.snapshot.quotes[0].capturedAt,chart.capturedAt);
 assert.equal(mergeAtlasLiveQuotes(stale,[chart],now+31000).connected,true);
 assert.equal(mergeAtlasLiveQuotes(stale,[chart],now+91000),stale);
});
