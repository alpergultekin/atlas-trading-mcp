import {loadAtlasObservations,observationsAsSeries,regularAtlasBars} from "./atlas-observations.mjs";
import { marketClock, marketSession } from "./research-schedule.mjs";

const round=n=>Number.isFinite(n)?Math.round(n*100)/100:null;
const nyParts=t=>{
  const clock=marketClock(new Date(t));
  return {date:clock.date,minute:clock.minute};
};
export function sessionSummaries(series, dailyBars=[]) {
  const q=series?.indicators?.quote?.[0]||{}, groups=new Map();
  for(const [i,t] of (series?.timestamp||[]).entries()){
    const [o,h,l,c,v]=[q.open?.[i],q.high?.[i],q.low?.[i],q.close?.[i],q.volume?.[i]];
    if(![t,o,h,l,c,v].every(Number.isFinite)||l<=0||v<0)continue;
    const {date,minute}=nyParts(t*1000), session=marketSession(date);
    if(!session.open)continue;
    const close=session.early?780:960;
    const kind=minute>=240&&minute<570?"pre":minute>=570&&minute<close?"regular":minute>=close&&minute<1200?"post":null;
    if(!kind)continue;
    const key=date+"/"+kind, previous=groups.get(key);
    if(!previous)groups.set(key,{date,session:kind,open:o,high:h,low:l,close:c,volume:v,asOf:new Date(t*1000).toISOString()});
    else {previous.high=Math.max(previous.high,h);previous.low=Math.min(previous.low,l);previous.close=c;previous.volume+=v;previous.asOf=new Date(t*1000).toISOString();}
  }
  return [...groups.values()].sort((a,b)=>b.asOf.localeCompare(a.asOf)).slice(0,15).map(g=>{
    const prior=dailyBars.filter(b=>nyParts(b.time).date<g.date).at(-1)?.close;
    return {...g,open:round(g.open),high:round(g.high),low:round(g.low),close:round(g.close),
      changePct:round((g.close/g.open-1)*100),vsPreviousClosePct:prior>0?round((g.close/prior-1)*100):null};
  });
}
export function intradayLevels(series,price,now=Date.now(),intervalMs=900000) {
  if(!Number.isFinite(price)||price<=0)return {supports:[],resistances:[]};
  const q=series?.indicators?.quote?.[0]||{};
  const bars=(series?.timestamp||[]).flatMap((t,i)=>{
    if(![t,q.high?.[i],q.low?.[i]].every(Number.isFinite)||t*1000+intervalMs>now)return [];
    const {date,minute}=nyParts(t*1000);
    if(minute<570||minute>=960||!marketSession(date).open)return [];
    return [{date,high:q.high[i],low:q.low[i]}];
  }).slice(-52);
  const lows=[],highs=[];
  for(let i=2;i<bars.length-2;i++){
    const b=bars[i],n=[...bars.slice(i-2,i),...bars.slice(i+1,i+3)];
    if(n.some(x=>x.date!==b.date))continue;
    if(n.every(x=>b.low<=x.low)&&b.low<price&&b.low>price*0.95)lows.push(b.low);
    if(n.every(x=>b.high>=x.high)&&b.high>price&&b.high<price*1.05)highs.push(b.high);
  }
  const distinct=a=>a.sort((x,y)=>Math.abs(x-price)-Math.abs(y-price)).filter((v,i,arr)=>!arr.slice(0,i).some(x=>Math.abs(x-v)<price*0.002)).slice(0,3).map(round);
  return {supports:distinct(lows),resistances:distinct(highs)};
}
const entities={amp:"&",lt:"<",gt:">",quot:'"',apos:"'",nbsp:" "};
function decode(s){
  return String(s||"").replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi,(_,e)=>{
    if(e[0]==="#"){const n=e[1]?.toLowerCase()==="x"?parseInt(e.slice(2),16):Number(e.slice(1));return n>0&&n<=0x10ffff?String.fromCodePoint(n):""}
    return entities[e.toLowerCase()]||"";
  }).replace(/<[^>]*>/g,"").trim();
}
export function parseNewsRss(xml,now=Date.now()) {
  return [...String(xml).matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].flatMap(([,item])=>{
    const field=tag=>decode(item.match(new RegExp("<"+tag+"(?:\\s[^>]*)?>([\\s\\S]*?)<\\/"+tag+">","i"))?.[1]);
    const title=field("title"),source=field("source"),url=field("link"),date=Date.parse(field("pubDate"));
    if(!title||!/^https:\/\//i.test(url)||!Number.isFinite(date)||date>now+300000||date<now-7*86400000)return [];
    return [{title:title.slice(0,240),source:source.slice(0,80),url,publishedAt:new Date(date).toISOString()}];
  }).filter((n,i,a)=>a.findIndex(x=>x.title===n.title)===i).sort((a,b)=>b.publishedAt.localeCompare(a.publishedAt)).slice(0,6);
}
export async function loadMarketContext(symbol,meta,dailyBars,{fetcher=fetch,now=Date.now(),price=null}={}) {
  const name=String(meta?.longName||meta?.shortName||"").replace(/[,"]/g,"").slice(0,80);
  const query=name ? '"' + name + '" stock' : '"' + symbol + '" stock';
  async function sessions(){
    const observations=await loadAtlasObservations(symbol,{now});
    if(!observations.length)throw Error("Taze Atlas görünür mumları yok");
    const series=observationsAsSeries(observations);
    return {rows:sessionSummaries(series,dailyBars),levels:intradayLevels(series,price,now,300000)};
  }
  async function news(){
    const r=await fetcher("https://news.google.com/rss/search?"+new URLSearchParams({q:query,hl:"en-US",gl:"US",ceid:"US:en"}),{signal:AbortSignal.timeout(12000),redirect:"error"});
    if(!r.ok)throw Error("Haber kaynağı HTTP "+r.status);
    return parseNewsRss((await r.text()).slice(0,1000000),now).filter(n=>!/(stock price, news, quote and history|quote and history)/i.test(n.title) && (!name || n.title.toLowerCase().includes(name.split(" ")[0].toLowerCase())));
  }
  const [s,n]=await Promise.allSettled([sessions(),news()]);
  return {sessions:s.status==="fulfilled"?s.value.rows:[],intraday:s.status==="fulfilled"?s.value.levels:{supports:[],resistances:[]},news:n.status==="fulfilled"?n.value:[],
    sessionsStatus:s.status==="rejected"?"unavailable":s.value.rows.length?"available":"empty",
    newsStatus:n.status==="rejected"?"unavailable":n.value.length?"available":"empty",
    sessionSource:"Atlas görünür grafik · 5 dk yerel yakalama",newsSource:"Google News RSS · başlıklar",asOf:new Date(now).toISOString()};
}
