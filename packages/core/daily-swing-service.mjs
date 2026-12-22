import { loadDailySwing,validSwingInterval,validSwingSymbol } from "./daily-swing.mjs";
import { marketClock,marketSession,readResearchFile,writeResearchFile } from "./research-schedule.mjs";
export function createDailySwingService({enabledTimer=false}={}) {
  let config={enabled:false,symbol:"SOXL",interval:60,lastSlot:null},report=null,running=false,lastAttempt=0;
  const ready=readResearchFile("daily-swing.json",null).then(saved=>{
    if(saved?.config&&validSwingSymbol(saved.config.symbol)&&validSwingInterval(saved.config.interval))
      config={...config,...saved.config,enabled:saved.config.enabled===true};
    report=saved?.report||null;
  });
  const save=()=>writeResearchFile("daily-swing.json",{config,report});
  async function analyze(symbol,interval){
    await ready;
    if(!validSwingSymbol(symbol)||!validSwingInterval(interval))throw Error("Geçersiz sembol veya aralık");
    if(running)throw Error("Başka bir analiz sürüyor");
    running=true;
    try{return await loadDailySwing(symbol,interval)}finally{running=false}
  }
  async function tick(){
    await ready;
    const now=Date.now(),c=marketClock(new Date(now)),s=marketSession(c.date),end=s.early?780:960;
    if(!config.enabled||!s.open||c.minute<570+config.interval||c.minute>=end+5||running||now-lastAttempt<90000)return;
    const slot=c.date+"/"+Math.floor((Math.min(c.minute,end)-570)/config.interval);
    if(slot===config.lastSlot)return;
    lastAttempt=now;
    try{
      const result=await analyze(config.symbol,config.interval);
      if(!result.fresh)throw Error("Son mum henüz güncel değil");
      report={result};config.lastSlot=slot;await save();
    }catch(error){report={error:String(error.message).slice(0,150)};await save()}
  }
  const timer=enabledTimer?setInterval(()=>{tick().catch(()=>{})},30000):null;timer?.unref();
  return {analyze,async status(){await ready;return {config,report,running}},
    async configure(body){
      await ready;if(running)throw Error("Analiz sürüyor");
      if(typeof body.enabled!=="boolean"||!validSwingSymbol(body.symbol)||!validSwingInterval(body.interval))throw Error("Geçersiz izleme ayarı");
      config={enabled:body.enabled,symbol:body.symbol,interval:body.interval,lastSlot:null};report=null;lastAttempt=0;await save();return config;
    },stop(){if(timer)clearInterval(timer)}};
}
