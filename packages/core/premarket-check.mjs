import {loadAtlasObservations} from "./atlas-observations.mjs";
import {readResearchFile} from "./research-schedule.mjs";
import { marketClock, marketSession } from "./research-schedule.mjs";

// Observation only. Premarket data is never treated as a regular-session ORB fill.
export function summarizePremarket(series, now = Date.now()) {
  if (series?.meta?.symbol !== "SOXL" || series.meta.currency !== "USD") throw Error("SOXL verisi doğrulanamadı");
  const clock = marketClock(new Date(now));
  if (!marketSession(clock.date).open || clock.minute < 240 || clock.minute >= 570)
    return { status: "outside", date: clock.date };
  const q = series.indicators?.quote?.[0] || {};
  const bars = (series.timestamp || []).flatMap((t, i) => {
    const time = t * 1000, c = marketClock(new Date(time));
    if (c.date !== clock.date || c.minute < 240 || c.minute >= 570 || time > now ||
        ![q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i]].every(n => Number.isFinite(n) && n > 0)) return [];
    return [{time, open:q.open[i], high:q.high[i], low:q.low[i], close:q.close[i], volume:q.volume?.[i]}];
  }).sort((a,b) => a.time-b.time);
  if (!bars.length) return {status:"unavailable", date:clock.date};
  const last = bars.at(-1), first = bars[0], completed = bars.filter(b => b.time + 60000 <= now);
  const previousClose = series.meta.regularMarketPrice;
  const hasVolume = completed.length > 0 && completed.every(b => Number.isFinite(b.volume) && b.volume > 0);
  const firstFive = completed.slice(0,5);
  const openingRange = firstFive.length === 5 && firstFive.every((b,i) => b.time === first.time + i*60000) &&
    marketClock(new Date(first.time)).minute === 240
    ? {high:Math.max(...firstFive.map(b=>b.high)), low:Math.min(...firstFive.map(b=>b.low))} : null;
  const recent = completed.slice(-6);
  return {status: now-last.time > 300000 ? "stale" : "observed", date:clock.date,
    asOf:new Date(last.time).toISOString(), previousClose:Number.isFinite(previousClose)&&previousClose>0?previousClose:null,
    price:last.close, changePct:previousClose>0?(last.close/previousClose-1)*100:null,
    firstPrice:first.open, low:Math.min(...bars.map(b=>b.low)), high:Math.max(...bars.map(b=>b.high)),
    completed:completed.length, recentSixChangePct:recent.length===6?(recent.at(-1).close/recent[0].open-1)*100:null,
    volume:hasVolume?completed.reduce((s,b)=>s+b.volume,0):null, openingRange,
    decision: !hasVolume ? "Hacim doğrulanamadı. Paper giriş beklemede." :
      "Seans öncesi gözlem. Mevcut ORB/VWAP paper stratejisi normal seansı bekliyor.",
    source:"Atlas görünür grafik · 5 dk yerel yakalama"};
}
export async function loadPremarket({now=Date.now(),reader=readResearchFile}={}) {
  const clock=marketClock(new Date(now)),source="Atlas görünür grafik · 5 dk yerel yakalama";
  if(!marketSession(clock.date).open||clock.minute<240||clock.minute>=570)
    return {status:"outside",date:clock.date,source};
  const archive=await reader("atlas-chart-history.json",[]);
  const latest=(Array.isArray(archive)?archive:[]).filter(x=>x?.symbol==="SOXL"&&x.source==="midas-atlas-visible-chart"&&x.currency==="USD"&&Number.isFinite(x.price)&&x.price>0&&Date.parse(x.capturedAt)<=now).sort((a,b)=>Date.parse(a.capturedAt)-Date.parse(b.capturedAt)).at(-1);
  if(!latest||now-Date.parse(latest.capturedAt)>30000)return {status:"unavailable",date:clock.date,source};
  const all=await loadAtlasObservations("SOXL",{now,reader:async()=>archive});
  const bars=all.filter(b=>b.date===clock.date&&b.minute>=240&&b.minute<570);
  const previous=all.filter(b=>b.date<clock.date&&b.sessionEnd).at(-1)?.close??null;
  const fromOpen=bars.length>0&&bars[0].minute===240&&bars.every((b,i)=>b.minute===240+i*5);
  const first=fromOpen?bars[0]:null,recent=bars.slice(-6);
  const recentComplete=recent.length===6&&recent.every((b,i)=>i===0||Date.parse(b.time)-Date.parse(recent[i-1].time)===300000);
  return {status:"observed",date:clock.date,source,asOf:latest.capturedAt,price:latest.price,previousClose:previous,
    changePct:previous?100*(latest.price/previous-1):null,firstPrice:first?.open??null,
    low:fromOpen?Math.min(...bars.map(b=>b.low)):null,high:fromOpen?Math.max(...bars.map(b=>b.high)):null,
    completed:bars.length,recentSixChangePct:recentComplete?100*(recent.at(-1).close/recent[0].open-1):null,
    volume:fromOpen?bars.reduce((n,b)=>n+b.volume,0):null,openingRange:null,
    decision:"Atlas gözlemi. Eksik geçmişte seans aralığı hesaplanmaz."};
}
