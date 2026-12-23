import {marketClock,marketSession,readResearchFile} from "./research-schedule.mjs";

// Captures are indicative local-time buckets, without an exchange timestamp.
export function atlasObservations(archive,symbol,now=Date.now()) {
  if(!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol||""))throw Error("Geçersiz sembol");
  const byTime=new Map();
  for(const x of Array.isArray(archive)?archive:[]){
    if(x?.source!=="midas-atlas-visible-chart"||x.symbol!==symbol||x.interval!=="5m"||x.currency!=="USD")continue;
    const t=Date.parse(x.bucket),captured=Date.parse(x.capturedAt);
    if(!Number.isFinite(t)||!Number.isFinite(captured)||t%300000!==0||t+300000>now||
      captured<t+240000||captured>=t+300000||![x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)||
      x.low<=0||x.high<Math.max(x.open,x.close)||x.low>Math.min(x.open,x.close)||x.volume<0)continue;
    const c=marketClock(new Date(t)),s=marketSession(c.date),end=s.early?780:960;
    if(!s.open||c.minute<240||c.minute>=1200||(s.early&&c.minute>=end))continue;
    if(!byTime.has(t)||captured>Date.parse(byTime.get(t).capturedAt))
      byTime.set(t,{date:c.date,minute:c.minute,time:new Date(t).toISOString(),end:new Date(t+300000).toISOString(),
        open:x.open,high:x.high,low:x.low,close:x.close,volume:x.volume,capturedAt:x.capturedAt,
        sessionEnd:c.minute+5===end});
  }
  return [...byTime.values()].sort((a,b)=>a.time.localeCompare(b.time));
}
export async function loadAtlasObservations(symbol,{now=Date.now(),reader=readResearchFile}={}){
  return atlasObservations(await reader("atlas-chart-history.json",[]),symbol,now);
}
export function regularAtlasBars(observations,interval=5,now=Date.now()){
  if(![5,15,60].includes(interval))throw Error("Geçersiz mum aralığı");
  const days=new Map(),today=marketClock(new Date(now)).date;
  for(const b of observations){
    const s=marketSession(b.date),end=s.early?780:960;
    if(b.minute<570||b.minute>=end)continue;
    if(!days.has(b.date))days.set(b.date,[]);
    days.get(b.date).push(b);
  }
  const out=[];
  for(const [date,day] of days){
    const s=marketSession(date),end=s.early?780:960;
    const continuous=day[0].minute===570&&day.every((b,i)=>b.minute===570+i*5);
    if(!continuous||date!==today&&day.at(-1).minute+5!==end)continue;
    for(let i=0;i+interval/5<=day.length;i+=interval/5){
      const a=day.slice(i,i+interval/5),first=a[0],last=a.at(-1);
      if(first.minute+interval>end)continue;
      out.push({date,time:first.time,end:last.end,open:first.open,high:Math.max(...a.map(x=>x.high)),
        low:Math.min(...a.map(x=>x.low)),close:last.close,volume:a.reduce((n,x)=>n+x.volume,0),
        sessionEnd:last.minute+5===end});
    }
  }
  return out;
}
export function extendedAtlasBars(observations,interval=5,now=Date.now()){
  if(![5,15,60].includes(interval))throw Error("Geçersiz mum aralığı");
  const days=new Map(),today=marketClock(new Date(now)).date;
  for(const b of observations){
    const s=marketSession(b.date),end=s.early?1020:1200;
    if(!s.open||b.minute<240||b.minute>=end)continue;
    if(!days.has(b.date))days.set(b.date,[]);
    days.get(b.date).push(b);
  }
  const out=[];
  for(const [date,day] of days){
    const s=marketSession(date),end=s.early?1020:1200;
    const continuous=day.length>0&&day.every((b,i)=>i===0||b.minute===day[i-1].minute+5);
    if(!continuous)continue;
    if(date!==today&&day.at(-1).minute+5<end&&day[0].minute>240)continue;
    for(let i=0;i+interval/5<=day.length;i+=interval/5){
      const a=day.slice(i,i+interval/5),first=a[0],last=a.at(-1);
      if(first.minute+interval>end)continue;
      out.push({date,time:first.time,end:last.end,open:first.open,high:Math.max(...a.map(x=>x.high)),
        low:Math.min(...a.map(x=>x.low)),close:last.close,volume:a.reduce((n,x)=>n+x.volume,0),
        sessionEnd:last.minute+5===end,minute:first.minute});
    }
  }
  return out;
}
export async function loadAtlasRegularBars(symbol,interval,{now=Date.now(),reader=readResearchFile}={}){
  const obs=await loadAtlasObservations(symbol,{now,reader}),bars=regularAtlasBars(obs,interval,now);
  if(!bars.length)throw Error("Atlas normal seans mumları yetersiz. 5 dk grafiğini bağlı tut.");
  const c=marketClock(new Date(now)),s=marketSession(c.date),end=s.early?780:960;
  if(s.open&&c.minute>=570+interval&&c.minute<end){
    const expected=570+Math.floor((c.minute-570)/interval)*interval;
    const last=bars.at(-1),lc=marketClock(new Date(last.end));
    if(last.date!==c.date||lc.minute!==expected)throw Error("Atlas mumları eksik veya güncel değil");
  }
  return bars;
}
export function observationsAsSeries(bars){
  return {timestamp:bars.map(b=>Date.parse(b.time)/1000),indicators:{quote:[Object.fromEntries(
    ["open","high","low","close","volume"].map(k=>[k,bars.map(b=>b[k])]))]}};
}
