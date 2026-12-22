import { STRATEGIES,loadPaperBars,simulateStrategy } from "./paper-strategies.mjs";
import { validSwingSymbol } from "./daily-swing.mjs";
import { normalizeRiskSettings } from "./paper-engine.mjs";
import { marketClock,marketSession,readResearchFile,writeResearchFile } from "./research-schedule.mjs";

export function createPaperStrategyService({enabledTimer=false}={}) {
  let config={enabled:false,symbol:"SOXL",method:"vwap",startAt:null},report=null,comparison=null,running=false,lastSlot=null,lastAttempt=0;
  const ready=readResearchFile("paper-strategies.json",null).then(saved=>{
    if(saved?.config&&validSwingSymbol(saved.config.symbol)&&STRATEGIES.includes(saved.config.method)){
      config=saved.config;report=saved.report||null;lastSlot=saved.lastSlot||null;
    }
  });
  const save=()=>writeResearchFile("paper-strategies.json",{config,report,lastSlot});
  function options(body){
    const risk=normalizeRiskSettings(body.risk||{});
    const feeBps=Number(body.feeBps??2),slippageBps=Number(body.slippageBps??5);
    if(![feeBps,slippageBps].every(v=>Number.isFinite(v)&&v>=0&&v<=100))throw Error("Geçersiz işlem maliyeti");
    return {risk,feeBps,slippageBps};
  }
  async function compare(body){
    await ready;if(running)throw Error("Başka bir simülasyon sürüyor");
    if(!validSwingSymbol(body.symbol))throw Error("Geçersiz sembol");
    const o=options(body);running=true;
    try{
      const bars=await loadPaperBars(body.symbol);
      if(bars.length<30)throw Error("Yeterli 15 dk mum yok");
      comparison={symbol:body.symbol,from:bars[0].time,to:bars.at(-1).end,checkedAt:new Date().toISOString(),
        results:STRATEGIES.map(m=>simulateStrategy(bars,m,o.risk,o))};
      return comparison;
    }finally{running=false}
  }
  async function tick(){
    await ready;if(!config.enabled||running)return;
    const now=Date.now(),c=marketClock(new Date(now)),s=marketSession(c.date),end=s.early?780:960;
    if(!s.open||c.minute<585||c.minute>=end+5||now-lastAttempt<90000)return;
    const slot=c.date+"/"+Math.floor((Math.min(c.minute,end)-570)/15);
    if(slot===lastSlot)return;
    lastAttempt=now;running=true;
    try{
      const bars=await loadPaperBars(config.symbol);
      if(!bars.length)throw Error("Mum verisi yok");
      const last=bars.at(-1),lastClock=marketClock(new Date(last.end));
      const actual=lastClock.date+"/"+Math.floor((lastClock.minute-570)/15);
      if(actual!==slot)throw Error("Son mum henüz kaynakta görünmüyor");
      if(Date.parse(bars[0].time)>Date.parse(config.startAt)+5*86400000)throw Error("Paper başlangıcı geçmiş verinin dışında kaldı. Yeni oturum başlat.");
      const result=simulateStrategy(bars,config.method,config.risk,{...config,startAt:config.startAt});
      report={result,checkedAt:new Date().toISOString(),barEnd:last.end};lastSlot=slot;await save();
    }catch(error){report={error:String(error.message).slice(0,150),checkedAt:new Date().toISOString()};await save()}
    finally{running=false}
  }
  const timer=enabledTimer?setInterval(()=>{tick().catch(()=>{})},30000):null;timer?.unref();
  return {
    compare,
    async status(){await ready;return {config,report,comparison,running}},
    async configure(body){
      await ready;if(running)throw Error("Simülasyon sürüyor");
      if(typeof body.enabled!=="boolean"||!validSwingSymbol(body.symbol)||!STRATEGIES.includes(body.method))throw Error("Geçersiz paper ayarı");
      const o=options(body);
      config={enabled:body.enabled,symbol:body.symbol,method:body.method,...o,startAt:body.enabled?new Date().toISOString():null};
      report=null;lastSlot=null;lastAttempt=0;await save();return config;
    },
    stop(){if(timer)clearInterval(timer)}
  };
}
