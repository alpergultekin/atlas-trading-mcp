import test from "node:test";
import assert from "node:assert/strict";
import { sessionSummaries,parseNewsRss,loadMarketContext } from "../packages/core/market-context.mjs";
import { returnsFromAtlas } from "../apps/dashboard/watchlist.mjs";

test("session summaries distinguish premarket, regular and after hours",()=>{
  const timestamp=["2026-12-18T13:00:00Z","2026-12-18T14:30:00Z","2026-12-18T21:15:00Z"].map(t=>Date.parse(t)/1000);
  const series={timestamp,indicators:{quote:[{open:[101,102,105],high:[103,106,107],low:[100,101,104],close:[102,105,106],volume:[10,20,5]}]}};
  const rows=sessionSummaries(series,[{time:"2026-12-17T14:30:00Z",close:100}]);
  assert.deepEqual(rows.map(r=>r.session),["post","regular","pre"]);
  assert.equal(rows[0].vsPreviousClosePct,6);
});
test("news parser excludes stale and unsafe links",()=>{
  const xml='<rss><item><title>ANT &amp; news</title><link>https://example.com/a</link><pubDate>Mon, 21 Dec 2026 06:00:00 GMT</pubDate><source>Example</source></item><item><title>bad</title><link>javascript:alert(1)</link><pubDate>Mon, 21 Dec 2026 06:00:00 GMT</pubDate></item></rss>';
  const n=parseNewsRss(xml,Date.parse("2026-12-21T08:00:00Z"));
  assert.equal(n.length,1);assert.equal(n[0].title,"ANT & news");
});
test("context failures are independent",async()=>{
  const c=await loadMarketContext("ANT",{shortName:"Anthropic"},[],{fetcher:async()=>{throw Error("offline")}});
  assert.equal(c.sessionsStatus,"unavailable");assert.equal(c.newsStatus,"unavailable");
});
test("Atlas quote fills returns against historical references",()=>{
  const r=returnsFromAtlas({price:110,returns:{"1D":3}},{referencePrices:{"1D":100,"1W":100,"1Y":null}});
  assert.equal(r["1D"],3);assert.ok(Math.abs(r["1W"]-10)<1e-8);assert.equal(r["1Y"],null);
});
