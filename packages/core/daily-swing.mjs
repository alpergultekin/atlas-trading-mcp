import {loadAtlasRegularBars} from "./atlas-observations.mjs";
import { marketClock, marketSession } from "./research-schedule.mjs";

const round=n=>Number.isFinite(n)?Math.round(n*100)/100:null;
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
export const validSwingSymbol=s=>typeof s==="string"&&/^[A-Z][A-Z0-9.-]{0,11}$/.test(s);
export const validSwingInterval=n=>n===15||n===60;

// Build only complete regular-session bars, anchored at 09:30 New York.
export function aggregateSwingBars(series,interval,now=Date.now()) {
  if(!validSwingInterval(interval))throw Error("Geçersiz mum aralığı");
  const q=series?.indicators?.quote?.[0]||{},groups=new Map();
  for(const [i,t] of (series?.timestamp||[]).entries()){
    const [open,high,low,close,volume]=[q.open?.[i],q.high?.[i],q.low?.[i],q.close?.[i],q.volume?.[i]];
    if(![t,open,high,low,close,volume].every(Number.isFinite)||low<=0||high<low||volume<0)continue;
    const d=new Date(t*1000),clock=marketClock(d),session=marketSession(clock.date),end=session.early?780:960;
    if(!session.open||clock.minute<570||clock.minute>=end)continue;
    const slot=Math.floor((clock.minute-570)/interval),start=570+slot*interval;
    if(start+interval>end)continue;
    const part=Math.floor((clock.minute-start)/15);
    const key=clock.date+"/"+slot;
    if(!groups.has(key))groups.set(key,{date:clock.date,start,parts:new Map()});
    groups.get(key).parts.set(part,{open,high,low,close,volume,time:t*1000-(clock.minute-start)*60000-d.getUTCSeconds()*1000});
  }
  return [...groups.values()].flatMap(g=>{
    const count=interval/15;
    if(g.parts.size!==count||Array.from({length:count},(_,i)=>i).some(i=>!g.parts.has(i)))return [];
    const parts=Array.from({length:count},(_,i)=>g.parts.get(i)),start=parts[0].time,end=start+interval*60000;
    if(end>now)return [];
    return [{date:g.date,time:new Date(start).toISOString(),end:new Date(end).toISOString(),
      open:parts[0].open,high:Math.max(...parts.map(x=>x.high)),low:Math.min(...parts.map(x=>x.low)),
      close:parts.at(-1).close,volume:parts.reduce((s,x)=>s+x.volume,0)}];
  }).sort((a,b)=>a.time.localeCompare(b.time));
}

export function trendIndicators(bars) {
  let ema=null,adx=null,plusDI=null,minusDI=null,atr=null;
  if(bars.length>=20){
    ema=mean(bars.slice(0,20).map(b=>b.close));
    for(const b of bars.slice(20))ema=b.close*(2/21)+ema*(19/21);
  }
  const tr=[],plus=[],minus=[];
  for(let i=1;i<bars.length;i++){
    const b=bars[i],p=bars[i-1],up=b.high-p.high,down=p.low-b.low;
    tr.push(Math.max(b.high-b.low,Math.abs(b.high-p.close),Math.abs(b.low-p.close)));
    plus.push(up>down&&up>0?up:0);minus.push(down>up&&down>0?down:0);
  }
  if(tr.length>=14){
    let t=mean(tr.slice(0,14)),p=mean(plus.slice(0,14)),m=mean(minus.slice(0,14)),dx=[];
    for(let i=13;i<tr.length;i++){
      if(i>13){t=(t*13+tr[i])/14;p=(p*13+plus[i])/14;m=(m*13+minus[i])/14}
      plusDI=t>0?100*p/t:0;minusDI=t>0?100*m/t:0;
      dx.push(plusDI+minusDI>0?100*Math.abs(plusDI-minusDI)/(plusDI+minusDI):0);
    }
    atr=t;
    if(dx.length>=14){adx=mean(dx.slice(0,14));for(const v of dx.slice(14))adx=(adx*13+v)/14}
  }
  return {ema20:round(ema),adx14:round(adx),plusDI:round(plusDI),minusDI:round(minusDI),atr14:round(atr)};
}

export function dailySwingAnalysis(bars,interval,now=Date.now()) {
  if(!validSwingInterval(interval))throw Error("Geçersiz mum aralığı");
  if(bars.length<6)throw Error("En az 6 tamamlanmış seans mumu gerekli");
  const six=bars.slice(-6),last=six.at(-1),ind=trendIndicators(bars);
  const up=six.filter(b=>b.close>b.open).length,down=six.filter(b=>b.close<b.open).length;
  let hhhl=0,lhll=0;
  for(let i=1;i<six.length;i++){
    if(six[i].high>six[i-1].high&&six[i].low>six[i-1].low)hhhl++;
    if(six[i].high<six[i-1].high&&six[i].low<six[i-1].low)lhll++;
  }
  const xmean=2.5,ymean=mean(six.map(b=>b.close));
  const slope=six.reduce((s,b,i)=>s+(i-xmean)*(b.close-ymean),0)/17.5;
  const prior=bars.slice(-21,-1),avg=prior.length>=20?mean(prior.map(b=>b.volume)):null;
  const volumeRatio=avg>0?last.volume/avg:null;
  const expectedDate=expectedSessionDate(interval,now),clock=marketClock(new Date(now)),session=marketSession(expectedDate);
  const limit=expectedDate===clock.date?Math.min(clock.minute,session.early?780:960):(session.early?780:960);
  const expectedMinute=570+Math.floor((limit-570)/interval)*interval;
  const fresh=expectedDate===last.date && marketClock(new Date(last.end)).minute===expectedMinute;
  const bullish=up>=4&&hhhl>=3&&slope>0&&ind.ema20!==null&&last.close>ind.ema20&&ind.adx14>=20&&ind.plusDI>ind.minusDI;
  const bearish=down>=4&&lhll>=3&&slope<0&&ind.ema20!==null&&last.close<ind.ema20&&ind.adx14>=20&&ind.minusDI>ind.plusDI;
  const direction=!fresh?"stale":bullish?"up":bearish?"down":"mixed";
  const support=Math.min(...six.map(b=>b.low)),resistance=Math.max(...six.map(b=>b.high));
  return {interval,asOf:last.end,price:round(last.close),fresh,direction,up,down,hhhl,lhll,
    slopePctPerBar:round(slope/last.close*100),changePct:round((last.close/six[0].open-1)*100),
    volumeRatio:round(volumeRatio),...ind,support:round(support),resistance:round(resistance),
    stopScenario:ind.atr14!==null?round(Math.max(0,support-0.25*ind.atr14)):null,
    candles:six.map(b=>({time:b.time,end:b.end,open:round(b.open),high:round(b.high),low:round(b.low),close:round(b.close),volume:b.volume,changePct:round((b.close/b.open-1)*100)})),
    crossedSession:new Set(six.map(b=>b.date)).size>1};
}

function previousOpen(date) {
  let d=new Date(date+"T12:00:00Z");
  do{d.setUTCDate(d.getUTCDate()-1)}while(!marketSession(d.toISOString().slice(0,10)).open);
  return d.toISOString().slice(0,10);
}
export function expectedSessionDate(interval,now=Date.now()) {
  const c=marketClock(new Date(now)),s=marketSession(c.date),end=s.early?780:960;
  return s.open&&Math.min(c.minute,end)>=570+interval?c.date:previousOpen(c.date);
}

export async function loadDailySwing(symbol,interval,{now=Date.now(),reader}={}) {
  if(!validSwingSymbol(symbol)||!validSwingInterval(interval))throw Error("Geçersiz sembol veya aralık");
  const bars=await loadAtlasRegularBars(symbol,interval,{now,reader});
  return {symbol,source:"Atlas görünür grafik · yerel yakalama zamanlı mumlar",checkedAt:new Date(now).toISOString(),...dailySwingAnalysis(bars,interval,now)};
}
