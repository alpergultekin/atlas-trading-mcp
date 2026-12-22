import { loadPaperBars,simulateStrategy } from "./paper-strategies.mjs";
import { normalizeRiskSettings } from "./paper-engine.mjs";
import { marketClock,marketSession,readResearchFile,writeResearchFile } from "./research-schedule.mjs";

export function simulateParallel(bars,risk,options={}) {
  return ["orb","vwap"].map(method=>simulateStrategy(bars,method,risk,options));
}
export function createPaperParallelService({enabledTimer=false}={}) {
  let config={enabled:false,symbol:"SOXL",startAt:null},report=null,history=[],lastSlot=null,running=false,lastAttempt=0;
  const ready=readResearchFile("paper-parallel.json",null).then(async saved=>{
    if(saved?.config?.symbol==="SOXL"&&typeof saved.config.enabled==="boolean"){
      config=saved.config;report=saved.report||null;
      if(saved?.config?.enabled&&saved.config.source!=="atlas-visible-v1"){
        config={...saved.config,enabled:false};
        report={error:"Eski sağlayıcı mumlarıyla açık oturum güvenli biçimde durduruldu. Atlas kaynağıyla yeni oturum başlat."};
      }lastSlot=saved.lastSlot||null;history=Array.isArray(saved.history)?saved.history:[];
      if(config.enabled&&!history.length&&enabledTimer){
        try{history=await loadPaperBars("SOXL");await save()}
        catch(error){report={error:String(error.message).slice(0,150)}}
      }
    }
  });
  const save=()=>writeResearchFile("paper-parallel.json",{config,report,lastSlot,history});
  function mergeHistory(incoming){
    const merged=[...new Map([...history,...incoming].map(b=>[b.time,b])).values()].sort((a,b)=>a.time.localeCompare(b.time));
    for(let i=1;i<merged.length;i++){
      const a=merged[i-1],b=merged[i];
      if(a.date===b.date&&Date.parse(b.time)-Date.parse(a.time)!==900000)throw Error("Yerel mum geçmişinde boşluk var");
      if(a.date!==b.date){
        if(!a.sessionEnd||marketClock(new Date(b.time)).minute!==570)throw Error("Eksik seans verisi");
        const d=new Date(a.date+"T12:00:00Z");
        d.setUTCDate(d.getUTCDate()+1);
        while(d.toISOString().slice(0,10)<b.date){
          if(marketSession(d.toISOString().slice(0,10)).open)throw Error("Eksik işlem günü");
          d.setUTCDate(d.getUTCDate()+1);
        }
      }
    }
    return merged;
  }
  async function tick(){
    await ready;if(!config.enabled||running)return;
    const now=Date.now(),c=marketClock(new Date(now)),s=marketSession(c.date),end=s.early?780:960;
    if(!s.open||c.minute<585||c.minute>=end+5||now-lastAttempt<90000)return;
    const slot=c.date+"/"+Math.floor((Math.min(c.minute,end)-570)/15);
    if(slot===lastSlot)return;
    running=true;lastAttempt=now;
    try{
      const bars=await loadPaperBars("SOXL");
      if(!bars.length)throw Error("Mum verisi yok");
      const last=bars.at(-1),lc=marketClock(new Date(last.end));
      if(lc.date+"/"+Math.floor((lc.minute-570)/15)!==slot)throw Error("Son tamamlanan mum kaynakta henüz görünmüyor");
      if(!history.length&&Date.parse(bars[0].time)>Date.parse(config.startAt))throw Error("Başlangıç veri penceresinin dışında. Yeni oturum başlat.");
      const merged=mergeHistory(bars);
      const sessions=new Set(merged.filter(b=>Date.parse(b.time)>=Date.parse(config.startAt)).map(b=>b.date));
      if(sessions.size>120)throw Error("120 seans sınırına ulaşıldı. Sonucu kaydedip oturumu durdur.");
      const results=simulateParallel(merged,config.risk,{startAt:config.startAt,feeBps:config.feeBps,slippageBps:config.slippageBps});
      history=merged;
      report={results,sessions:new Set(merged.filter(b=>Date.parse(b.time)>=Date.parse(config.startAt)).map(b=>b.date)).size,barEnd:last.end,checkedAt:new Date().toISOString()};
      lastSlot=slot;await save();
    }catch(error){
      report={...(report?.results?report:{}),error:String(error.message).slice(0,150),checkedAt:new Date().toISOString()};
      await save();
    }finally{running=false}
  }
  const timer=enabledTimer?setInterval(()=>{tick().catch(()=>{})},30000):null;timer?.unref();
  return {
    async status(){await ready;return {config,report,running}},
    async start(body){
      await ready;if(running||config.enabled)throw Error("Paralel paper oturumu zaten etkin");
      const risk=normalizeRiskSettings(body.risk||{});
      const feeBps=Number(body.feeBps??2),slippageBps=Number(body.slippageBps??5);
      if(![feeBps,slippageBps].every(n=>Number.isFinite(n)&&n>=0&&n<=100))throw Error("Geçersiz işlem maliyeti");
      running=true;
      try{
        const bars=await loadPaperBars("SOXL");
        if(bars.length<30)throw Error("Yeterli SOXL geçmişi yok");
        config={enabled:true,symbol:"SOXL",source:"atlas-visible-v1",startAt:new Date().toISOString(),risk,feeBps,slippageBps};
        report=null;history=bars;lastSlot=null;lastAttempt=0;await save();return config;
      }finally{running=false}
    },
    async stopSession(){
      await ready;if(running)throw Error("Hesaplama sürüyor");
      config={...config,enabled:false};await save();return config;
    },
    stop(){if(timer)clearInterval(timer)}
  };
}
