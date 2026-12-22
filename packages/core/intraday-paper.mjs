import {loadAtlasRegularBars} from "./atlas-observations.mjs";
import {normalizeRiskSettings} from "./paper-engine.mjs";
import {marketClock,marketSession} from "./research-schedule.mjs";

const round=n=>Math.round(n*100)/100;
const mean=a=>a.reduce((s,x)=>s+x,0)/a.length;
export const METHODS=["orb5","vwap5"];

// Yahoo timestamps denote the beginning of each five-minute bar.
export function parseFiveMinute(series,now=Date.now()){
  if(series?.meta?.symbol!=="SOXL"||series.meta.currency!=="USD"||series.meta.dataGranularity!=="5m")
    throw Error("SOXL 5 dk kaynağı doğrulanamadı");
  const q=series.indicators?.quote?.[0]||{};
  const bars=(series.timestamp||[]).flatMap((t,i)=>{
    const ms=t*1000,c=marketClock(new Date(ms)),s=marketSession(c.date),end=s.early?780:960;
    const [open,high,low,close,volume]=[q.open?.[i],q.high?.[i],q.low?.[i],q.close?.[i],q.volume?.[i]];
    if(!s.open||c.minute<570||c.minute+5>end||(c.minute-570)%5!==0||
       ms+300000>now||![ms,open,high,low,close,volume].every(Number.isFinite)||
       low<=0||high<Math.max(open,close)||low>Math.min(open,close)||volume<0)return [];
    return [{date:c.date,time:new Date(ms).toISOString(),end:new Date(ms+300000).toISOString(),
      open,high,low,close,volume,sessionEnd:c.minute+5===end}];
  }).sort((a,b)=>a.time.localeCompare(b.time));
  // A historical session with missing candles cannot be closed reliably.
  // Exclude the entire session rather than invent an exit price.
  const today=marketClock(new Date(now)).date, groups=new Map();
  for(const b of bars){if(!groups.has(b.date))groups.set(b.date,[]);groups.get(b.date).push(b)}
  const usable=[];
  for(const [date,group] of groups){
    const fromOpen=marketClock(new Date(group[0].time)).minute===570;
    const continuous=group.every((b,i)=>i===0||Date.parse(b.time)-Date.parse(group[i-1].time)===300000);
    if(date!==today&&(!fromOpen||!continuous||!group.at(-1).sessionEnd))continue;
    usable.push(...group);
  }
  validateBars(usable);
  return usable;
}
export function validateBars(bars){
  for(let i=1;i<bars.length;i++){
    const p=bars[i-1],b=bars[i];
    if(p.date===b.date&&Date.parse(b.time)-Date.parse(p.time)!==300000)
      throw Error("5 dk mum geçmişinde boşluk var");
    if(p.date!==b.date&&(!p.sessionEnd||marketClock(new Date(b.time)).minute!==570))
      throw Error("Eksik seans verisi");
  }
}
export async function loadFiveMinute({now=Date.now(),reader}={}){
  const bars=await loadAtlasRegularBars("SOXL",5,{now,reader});
  validateBars(bars);
  return bars;
}

// Long-only. Signals at completed close, fills at the next bar's open.
// Each method has independent cash and daily loss limits.
export function simulateFiveMinute(bars,method,settings,{startAt=null,feeBps=2,slippageBps=5}={}){
  if(!METHODS.includes(method))throw Error("Geçersiz yöntem");
  if(![feeBps,slippageBps].every(n=>Number.isFinite(n)&&n>=0&&n<=100))throw Error("Geçersiz maliyet");
  validateBars(bars);
  const risk=normalizeRiskSettings(settings),fee=feeBps/10000,slip=slippageBps/10000;
  let cash=risk.capital,pos=null,pending=null,day=null,dayBars=[],loss=0,peak=cash,dd=0,breakAt=null,cooldown=-1;
  const trades=[];
  const close=(raw,reason,b)=>{
    const price=raw*(1-slip),proceeds=pos.qty*price*(1-fee),pnl=proceeds-pos.cost;
    cash+=proceeds;loss+=Math.max(0,-pnl);
    trades.push({side:"sell",time:b.end,price:round(price),quantity:pos.qty,pnl:round(pnl),reason});
    pos=null;cooldown=dayBars.length;pending=null;
  };
  for(const b of bars){
    if(day!==b.date){day=b.date;dayBars=[];loss=0;pending=null;breakAt=null;cooldown=-1}
    const active=!startAt||Date.parse(b.time)>=Date.parse(startAt);
    if(active&&pending&&!pos){
      const price=b.open*(1+slip),stop=Math.max(pending.stop,price*(1-risk.stopLossPercent/100)),target=pending.target??(price+1.5*(price-stop));
      const remaining=Math.max(0,risk.capital*risk.maxDailyLossPercent/100-loss);
      const perRisk=price*(1+fee)-stop*(1-slip)*(1-fee);
      if(stop>0&&stop<price&&target>price&&perRisk>0){
        const qty=Math.floor(Math.min(cash/(price*(1+fee)),risk.maxOrderValue/(price*(1+fee)),remaining/perRisk)*1e6)/1e6;
        if(qty>0){
          const cost=qty*price*(1+fee);cash-=cost;pos={qty,cost,stop,target};
          trades.push({side:"buy",time:b.time,price:round(price),quantity:qty,reason:pending.reason});
        }
      }
    }
    pending=null;
    if(pos){
      if(b.low<=pos.stop)close(Math.min(b.open,pos.stop),"stop",b);
      else if(b.high>=pos.target)close(pos.target,"target",b);
      else if(b.sessionEnd)close(b.close,"session-end",b);
    }
    dayBars.push(b);
    const n=dayBars.length,c=marketClock(new Date(b.time)),end=marketSession(b.date).early?780:960;
    // Require the complete session from its opening bar. Avoid new entries near close.
    const complete=marketClock(new Date(dayBars[0].time)).minute===570;
    if(active&&complete&&!pos&&!b.sessionEnd&&c.minute<end-15&&n>cooldown+1&&n>=4){
      const prev=dayBars.at(-2),first=dayBars.slice(0,3),hi=Math.max(...first.map(x=>x.high)),lo=Math.min(...first.map(x=>x.low));
      const recent=dayBars.slice(-6),atr=mean(recent.map(x=>x.high-x.low));
      const priorVol=dayBars.slice(Math.max(0,n-7),-1),avgVol=mean(priorVol.map(x=>x.volume));
      if(atr>0&&avgVol>0&&b.volume>0){
        if(method==="orb5"){
          if(b.close>hi&&prev.close<=hi&&b.volume>=avgVol){breakAt=n}
          else if(breakAt!==null&&n-breakAt>=1&&n-breakAt<=3&&b.close>hi&&b.low<=hi+0.15*atr){
            pending={stop:Math.max(lo,Math.min(hi,b.low)-0.15*atr),reason:"15 dk aralık kırılımı ve geri test"};breakAt=null;
          }
          if(b.close<=hi||breakAt!==null&&n-breakAt>3)breakAt=null;
        }else if(n>=7){
          const weighted=a=>{
            const v=a.reduce((s,x)=>s+x.volume,0);
            if(!v)return null;
            const m=a.reduce((s,x)=>s+(x.high+x.low+x.close)/3*x.volume,0)/v;
            const sd=Math.sqrt(a.reduce((s,x)=>s+(((x.high+x.low+x.close)/3)-m)**2*x.volume,0)/v);
            return {m,sd};
          };
          const old=weighted(dayBars.slice(0,-1)),cur=weighted(dayBars);
          const path=recent.slice(1).reduce((s,x,i)=>s+Math.abs(x.close-recent[i].close),0);
          const efficiency=path?Math.abs(recent.at(-1).close-recent[0].close)/path:1;
          if(old&&cur&&old.sd>0&&prev.close<=old.m-1.5*old.sd&&b.close>prev.close&&efficiency<0.7){
            const stop=Math.min(prev.low,b.low)-0.25*atr;
            if(cur.m-b.close>=b.close-stop)pending={stop,target:cur.m,reason:"VWAP alt bandından dönüş"};
          }
        }
      }
    }
    const equity=cash+(pos?pos.qty*b.close:0);peak=Math.max(peak,equity);dd=Math.max(dd,(peak-equity)/peak*100);
  }
  const equity=cash+(pos?pos.qty*(bars.at(-1)?.close||0):0);
  return {method,capital:risk.capital,equity:round(equity),returnPct:round((equity/risk.capital-1)*100),
    maxDrawdownPct:round(dd),closedTrades:trades.filter(t=>t.side==="sell").length,
    openPosition:pos?{quantity:pos.qty,stop:round(pos.stop),target:round(pos.target)}:null,
    trades:trades.slice(-100),feeBps,slippageBps};
}
