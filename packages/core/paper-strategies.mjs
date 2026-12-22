import {loadAtlasRegularBars} from "./atlas-observations.mjs";
import { normalizeRiskSettings } from "./paper-engine.mjs";
import { aggregateSwingBars,validSwingSymbol,trendIndicators } from "./daily-swing.mjs";
import { marketClock,marketSession } from "./research-schedule.mjs";

export const STRATEGIES=["vwap","orb","sweep","rsi-bb","grid"];
const round=n=>Math.round(n*100)/100;
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const sd=a=>{const m=mean(a);return Math.sqrt(mean(a.map(x=>(x-m)**2)))};
const trueRange=(b,p)=>Math.max(b.high-b.low,Math.abs(b.high-p.close),Math.abs(b.low-p.close));
function indicators(bars,i) {
  const b=bars[i],day=bars.slice(0,i+1).filter(x=>x.date===b.date);
  let weight=0,total=0;
  for(const x of day){const p=(x.high+x.low+x.close)/3;weight+=x.volume;total+=p*x.volume}
  const vwap=weight?total/weight:null;
  const variance=weight?day.reduce((s,x)=>s+(((x.high+x.low+x.close)/3)-vwap)**2*x.volume,0)/weight:null;
  const closes=bars.slice(Math.max(0,i-19),i+1).map(x=>x.close);
  const mid=closes.length===20?mean(closes):null,dev=closes.length===20?sd(closes):null;
  let gain=0,loss=0,rsi=null,atr=null;
  const changes=bars.slice(1,i+1).map((x,j)=>x.close-bars[j].close);
  if(changes.length>=14){
    gain=mean(changes.slice(0,14).map(x=>Math.max(0,x)));loss=mean(changes.slice(0,14).map(x=>Math.max(0,-x)));
    for(const c of changes.slice(14)){gain=(gain*13+Math.max(0,c))/14;loss=(loss*13+Math.max(0,-c))/14}
    rsi=loss===0?(gain===0?50:100):100-100/(1+gain/loss);
    const tr=bars.slice(1,i+1).map((x,j)=>trueRange(x,bars[j]));
    atr=mean(tr.slice(0,14));for(const x of tr.slice(14))atr=(atr*13+x)/14;
  }
  return {day,vwap,band:variance===null?null:Math.sqrt(variance),mid,dev,rsi,atr};
}
function fromOpen(day) {
  return day.length>0&&marketClock(new Date(day[0].time)).minute===570&&
    day.every((b,i)=>i===0||Date.parse(b.time)-Date.parse(day[i-1].time)===900000);
}
function signal(method,bars,i,position,state) {
  const b=bars[i],p=bars[i-1];if(!p)return null;
  const x=indicators(bars,i);if(!x.atr||!x.mid)return null;
  const atr=x.atr;
  const rangeAllowed=()=>{const adx=trendIndicators(bars.slice(Math.max(0,i-59),i+1)).adx14;return adx!==null&&adx<25};
  const make=(stop,target,reason,extra={})=>stop>0&&stop<b.close&&target>b.close?{stop,target,reason,...extra}:null;
  if(method==="vwap"&&!position&&x.vwap&&x.band>0&&x.day.length>=4&&fromOpen(x.day)){
    const prev=indicators(bars,i-1);
    if(p.date===b.date&&prev.vwap&&prev.band>0&&p.close<=prev.vwap-2*prev.band&&b.close>p.close&&rangeAllowed())
      return make(Math.min(p.low,b.low)-0.25*atr,x.vwap,"VWAP alt bandından dönüş");
  }
  if(method==="orb"&&!position&&x.day.length>=3&&fromOpen(x.day)){
    const first=x.day.slice(0,2),high=Math.max(...first.map(v=>v.high)),low=Math.min(...first.map(v=>v.low));
    if(p.date!==b.date) return null;
    if(b.close>high&&p.close<=high){state.orbBreak=b.date;return null}
    if(x.day.length>=4&&b.close>high&&p.close>high&&b.low<=high+0.2*atr&&state.orbBreak===b.date&&b.volume>=mean(bars.slice(i-20,i).map(v=>v.volume))){
      const stop=Math.min(low,b.low)-0.1*atr;
      state.orbBreak=null;return make(stop,b.close+2*(b.close-stop),"30 dk açılış aralığı kırılımı ve geri test");
    }
    if(b.close<=high)state.orbBreak=null;
  }
  if(method==="sweep"&&!position){
    const dates=[...new Set(bars.slice(0,i+1).map(v=>v.date))],prev=dates.at(-2);
    const yesterday=bars.filter(v=>v.date===prev);
    const prevSession=marketSession(prev||"");
    if(prevSession.open&&fromOpen(yesterday)&&yesterday.length===(prevSession.early?14:26)){
      const low=Math.min(...yesterday.map(v=>v.low));
      if(b.low<low&&b.close>low&&b.close>b.open)
        return make(b.low-0.25*atr,b.close+2*(b.close-b.low+0.25*atr),"Önceki seans dibinin altından dönüş");
    }
  }
  if(method==="rsi-bb"&&!position&&x.rsi!==null&&x.dev>0){
    const prevCloses=bars.slice(Math.max(0,i-20),i).map(v=>v.close),prevMid=mean(prevCloses),prevDev=sd(prevCloses);
    const engulf=b.close>b.open&&p.close<p.open&&b.open<=p.close&&b.close>=p.open;
    const pin=b.close>b.open&&Math.min(b.open,b.close)-b.low>=2*Math.abs(b.close-b.open);
    if(p.low<=prevMid-2*prevDev&&x.rsi<=35&&(engulf||pin)&&rangeAllowed())
      return make(Math.min(p.low,b.low)-0.25*atr,x.mid,"Bollinger ve RSI dönüş mumu");
  }
  if(method==="grid"&&x.dev>0){
    if(!position&&b.close<=x.mid-x.dev&&b.close> x.mid-3*x.dev&&rangeAllowed())
      return make(x.mid-3*x.dev,x.mid,"Sınırlı grid ilk kademe",{gridMid:x.mid,gridDev:x.dev,tranches:1});
    if(position?.gridMid&&position.tranches<3&&b.close<=position.gridMid-(position.tranches+1)*position.gridDev&&b.close>position.stop&&rangeAllowed())
      return {stop:position.stop,target:position.target,reason:"Grid ek kademe",add:true,gridMid:position.gridMid,gridDev:position.gridDev};
  }
  return null;
}

// A signal is known at candle close and can fill only at the next candle open.
// Each method has an independent paper account. Stop wins if stop and target touch together.
export function simulateStrategy(bars,method,settings,{startAt=null,feeBps=2,slippageBps=5}={}) {
  if(!STRATEGIES.includes(method))throw Error("Geçersiz yöntem");
  const risk=normalizeRiskSettings(settings);
  if(![feeBps,slippageBps].every(v=>Number.isFinite(v)&&v>=0&&v<=100))throw Error("Geçersiz işlem maliyeti");
  let cash=risk.capital,position=null,pending=null,day=null,loss=0,peak=cash,drawdown=0;
  const trades=[],state={},fee=feeBps/10000,slip=slippageBps/10000;
  function close(raw,reason,b){
    const price=raw*(1-slip),proceeds=position.qty*price*(1-fee),pnl=proceeds-position.cost;
    cash+=proceeds;loss+=Math.max(0,-pnl);
    trades.push({side:"sell",time:b.end,price:round(price),quantity:position.qty,pnl:round(pnl),reason});
    position=null;
  }
  for(let i=0;i<bars.length;i++){
    const b=bars[i];
    if(startAt&&Date.parse(b.time)<Date.parse(startAt))continue;
    if(day!==b.date){day=b.date;loss=0;pending=null}
    if(pending){
      const price=b.open*(1+slip),stop=Math.max(pending.stop,price*(1-risk.stopLossPercent/100),position?.stop||0);
      const target=pending.target;
      if(stop>0&&stop<price&&target>price&&(!position||pending.add)){
        const limit=risk.capital*risk.maxDailyLossPercent/100,remaining=Math.max(0,limit-loss);
        const perRisk=price*(1+fee)-stop*(1-slip)*(1-fee);
        const committed=position?Math.max(0,position.cost-position.qty*stop*(1-slip)*(1-fee)):0;
        const room=Math.max(0,risk.maxOrderValue-(position?.cost||0));
        const tranche=method==="grid"?risk.maxOrderValue/3:room;
        const qty=Math.floor(Math.min(cash/(price*(1+fee)),room/(price*(1+fee)),tranche/(price*(1+fee)),Math.max(0,remaining-committed)/perRisk)*1e6)/1e6;
        if(qty>0){
          const cost=qty*price*(1+fee);cash-=cost;
          if(position){position.qty+=qty;position.cost+=cost;position.tranches++;position.stop=stop}
          else position={qty,cost,stop,target,tranches:1,gridMid:pending.gridMid,gridDev:pending.gridDev};
          trades.push({side:"buy",time:b.time,price:round(price),quantity:qty,reason:pending.reason});
        }
      }
      pending=null;
    }
    if(position){
      if(b.low<=position.stop)close(Math.min(b.open,position.stop),"stop",b);
      else if(b.high>=position.target)close(position.target,"target",b);
    }
    const endDay=i===bars.length-1||bars[i+1].date!==b.date;
    // The final available bar may still be mid-session in forward paper mode.
    const clock=marketEnd(b);
    if(position&&endDay&&clock)close(b.close,"session-end",b);
    const equity=cash+(position?position.qty*b.close:0);
    peak=Math.max(peak,equity);drawdown=Math.max(drawdown,peak>0?(peak-equity)/peak*100:0);
    if(!endDay||!clock)pending=signal(method,bars,i,position,state);
  }
  const equity=cash+(position?position.qty*bars.at(-1).close:0);
  return {method,capital:risk.capital,equity:round(equity),returnPct:round((equity/risk.capital-1)*100),
    maxDrawdownPct:round(drawdown),closedTrades:trades.filter(t=>t.side==="sell").length,
    openPosition:position?{quantity:position.qty,stop:round(position.stop),target:round(position.target)}:null,
    trades:trades.slice(-100),feeBps,slippageBps};
}
function marketEnd(b){
  // UTC timestamp of the next bar is unavailable here. The caller sets sessionEnd.
  return b.sessionEnd===true;
}
export function markSessionEnds(bars) {
  return bars.map(b=>{
    const end=marketClock(new Date(b.end)).minute,close=marketSession(b.date).early?780:960;
    return {...b,sessionEnd:end===close};
  });
}
export async function loadPaperBars(symbol,{now=Date.now(),reader}={}) {
  if(!validSwingSymbol(symbol))throw Error("Geçersiz sembol");
  const bars=markSessionEnds(await loadAtlasRegularBars(symbol,15,{now,reader}));
  for(let i=1;i<bars.length;i++){
    const p=bars[i-1],b=bars[i];
    if(p.date===b.date&&Date.parse(b.time)-Date.parse(p.time)!==900000)throw Error("Mum geçmişinde boşluk var");
    if(p.date!==b.date&&!p.sessionEnd)throw Error("Önceki seans eksik");
  }
  return bars;
}
