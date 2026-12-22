import {normalizeRiskSettings} from "./paper-engine.mjs";
import {marketClock,marketSession} from "./research-schedule.mjs";

export const EXT_METHODS=["breakout","reversion"];
export const EXT_SESSIONS=["pre","post"];
const mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const round=n=>Math.round(n*100)/100;

export function atlasWindow(clock){
  const s=marketSession(clock.date);if(!s.open)return null;
  const close=s.early?780:960;
  if(clock.minute>=240&&clock.minute<570)return {kind:"pre",start:240,end:570};
  if(clock.minute>=570&&clock.minute<close)return {kind:"regular",start:570,end:close};
  if(!s.early&&clock.minute>=960&&clock.minute<1200)return {kind:"post",start:960,end:1200};
  return null;
}

export function buildAtlasGroups(observations,startAt,now=Date.now()){
  const lower=Math.floor(Date.parse(startAt)/300000)*300000,groups=new Map();
  if(!Number.isFinite(lower))throw Error("Geçersiz başlangıç");
  for(const x of observations){
    if(x?.source!=="midas-atlas-visible-chart"||x.symbol!=="SOXL"||x.interval!=="5m"||x.currency!=="USD")continue;
    const ms=Date.parse(x.bucket),captured=Date.parse(x.capturedAt);
    // Only use a chart reading taken in the final minute of its local bucket.
    if(!Number.isFinite(ms)||!Number.isFinite(captured)||ms<lower||ms+300000>now||
      captured<ms+240000||captured>=ms+300000||![x.open,x.high,x.low,x.close,x.volume].every(Number.isFinite)||
      x.low<=0||x.high<Math.max(x.open,x.close)||x.low>Math.min(x.open,x.close)||x.volume<0)continue;
    const c=marketClock(new Date(ms)),w=atlasWindow(c);if(!w||ms%300000!==0)continue;
    const key=c.date+"/"+w.kind;
    if(!groups.has(key))groups.set(key,{date:c.date,kind:w.kind,start:w.start,end:w.end,bars:[]});
    groups.get(key).bars.push({time:x.bucket,end:new Date(ms+300000).toISOString(),minute:c.minute,
      open:x.open,high:x.high,low:x.low,close:x.close,volume:x.volume});
  }
  const firstClock=marketClock(new Date(lower));
  return [...groups.values()].map(g=>{
    g.bars=[...new Map(g.bars.map(b=>[b.time,b])).values()].sort((a,b)=>a.time.localeCompare(b.time));
    const expectedStart=g.date===firstClock.date?Math.max(g.start,firstClock.minute):g.start;
    const contiguous=g.bars[0].minute===expectedStart&&g.bars.every((b,i)=>b.minute===expectedStart+i*5);
    const complete=contiguous&&g.bars.at(-1).minute+5===g.end;
    const endTime=Date.parse(g.bars[0].time)+(g.end-g.bars[0].minute)*60000;
    return {...g,start:expectedStart,contiguous,complete,endTime};
  }).sort((a,b)=>a.bars[0].time.localeCompare(b.bars[0].time));
}

// Price-only proxy. No observed spread or volume is available from this source.
// Fills are hypothetical, at the next bar open with an assumed adverse spread/slippage.
export function simulateExtended(groups,kind,method,settings,{startAt=null,feeBps=2,slippageBps=25}={}){
  if(!EXT_SESSIONS.includes(kind)||!EXT_METHODS.includes(method))throw Error("Geçersiz yöntem");
  if(![feeBps,slippageBps].every(n=>Number.isFinite(n)&&n>=0&&n<=100))throw Error("Geçersiz maliyet");
  const risk=normalizeRiskSettings(settings),fee=feeBps/10000,slip=slippageBps/10000;
  let cash=risk.capital,peak=cash,dd=0;const trades=[];
  for(const g of groups.filter(g=>g.kind===kind)){
    if(!g.contiguous)throw Error("Atlas mumlarında boşluk var");
    let pos=null,pending=null,loss=0,breakAt=null,cooldown=-1;
    const close=(raw,reason,b,i)=>{
      const price=raw*(1-slip),proceeds=pos.qty*price*(1-fee),pnl=proceeds-pos.cost;
      cash+=proceeds;loss+=Math.max(0,-pnl);
      trades.push({side:"sell",time:b.end,price:round(price),quantity:pos.qty,pnl:round(pnl),reason});
      pos=null;pending=null;cooldown=i+1;
    };
    for(let i=0;i<g.bars.length;i++){
      const b=g.bars[i],active=!startAt||Date.parse(b.time)>=Date.parse(startAt);
      if(active&&pending&&!pos){
        const price=b.open*(1+slip),stop=Math.max(pending.stop,price*(1-risk.stopLossPercent/100));
        const target=pending.target??price+1.5*(price-stop),remaining=Math.max(0,risk.capital*risk.maxDailyLossPercent/100-loss);
        const perRisk=price*(1+fee)-stop*(1-slip)*(1-fee);
        if(stop>0&&stop<price&&target>price&&perRisk>0){
          const qty=Math.floor(Math.min(cash/(price*(1+fee)),risk.maxOrderValue/(price*(1+fee)),remaining/perRisk)*1e6)/1e6;
          if(qty>0){const cost=qty*price*(1+fee);cash-=cost;pos={qty,cost,stop,target};
            trades.push({side:"buy",time:b.time,price:round(price),quantity:qty,reason:pending.reason})}
        }
      }
      pending=null;
      if(pos){
        if(b.low<=pos.stop)close(Math.min(b.open,pos.stop),"stop",b,i);
        else if(b.high>=pos.target)close(pos.target,"target",b,i);
        else if(b.minute+5===g.end)close(b.close,"window-end",b,i);
      }
      const nearEnd=b.minute+5>=g.end-10;
      if(active&&!pos&&!nearEnd&&i>=3&&i>cooldown){
        const a=g.bars.slice(0,i+1),prev=a.at(-2),recent=a.slice(-12);
        const atr=mean(recent.map(x=>x.high-x.low));
        if(atr>0&&b.volume>0&&method==="breakout"){
          const first=a.slice(0,3),hi=Math.max(...first.map(x=>x.high)),lo=Math.min(...first.map(x=>x.low));
          if(b.close>hi&&prev.close<=hi&&b.volume>0&&b.volume>=mean(a.slice(-7,-1).map(x=>x.volume)))breakAt=i;
          else if(breakAt!==null&&i-breakAt>=1&&i-breakAt<=3&&b.close>hi&&b.low<=hi+0.15*atr){
            pending={stop:Math.max(lo,Math.min(hi,b.low)-0.15*atr),reason:"İlk gözlenen 15 dk aralık geri testi"};breakAt=null;
          }
          if(b.close<=hi||breakAt!==null&&i-breakAt>3)breakAt=null;
        }else if(atr>0&&b.volume>0&&method==="reversion"&&i>=12){
          const ema=recent.reduce((v,x,j)=>j?v+(x.close-v)*2/13:x.close,0);
          const prevRange=mean(a.slice(-13,-1).map(x=>x.high-x.low));
          const prevEma=a.slice(-13,-1).reduce((v,x,j)=>j?v+(x.close-v)*2/13:x.close,0);
          if(prev.close<prevEma-1.5*prevRange&&b.close>prev.close&&ema-b.close>=b.close-(Math.min(prev.low,b.low)-0.25*atr))
            pending={stop:Math.min(prev.low,b.low)-0.25*atr,target:ema,reason:"Fiyat ortalamasına dönüş"};
        }
      }
      const equity=cash+(pos?pos.qty*b.close:0);peak=Math.max(peak,equity);dd=Math.max(dd,(peak-equity)/peak*100);
    }
    if(pos&&!g.complete&&g.date!==groups.at(-1)?.date)throw Error("Açık pozisyon için seans sonu verisi eksik");
    if(pos&&g.complete)throw Error("Seans sonunda pozisyon kapatılamadı");
    if(pos&&g!==groups.filter(x=>x.kind===kind).at(-1))throw Error("Eksik seans çıkışı");
    if(pos){
      const equity=cash+pos.qty*g.bars.at(-1).close;
      return {kind,method,capital:risk.capital,equity:round(equity),returnPct:round((equity/risk.capital-1)*100),
        maxDrawdownPct:round(dd),closedTrades:trades.filter(t=>t.side==="sell").length,
        openPosition:{quantity:pos.qty,stop:round(pos.stop),target:round(pos.target)},trades:trades.slice(-100),feeBps,slippageBps};
    }
  }
  return {kind,method,capital:risk.capital,equity:round(cash),returnPct:round((cash/risk.capital-1)*100),
    maxDrawdownPct:round(dd),closedTrades:trades.filter(t=>t.side==="sell").length,openPosition:null,trades:trades.slice(-100),feeBps,slippageBps};
}
