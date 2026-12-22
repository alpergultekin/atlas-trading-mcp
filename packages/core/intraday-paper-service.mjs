import {loadFiveMinute,simulateFiveMinute,METHODS,validateBars} from "./intraday-paper.mjs";
import {normalizeRiskSettings} from "./paper-engine.mjs";
import {marketClock,marketSession,readResearchFile,writeResearchFile} from "./research-schedule.mjs";

export function createIntradayPaperService({enabledTimer=false,loader=loadFiveMinute}={}){
  let config={enabled:false,symbol:"SOXL",startAt:null},history=[],report=null,baseline=null,lastSlot=null,running=false,lastAttempt=0;
  const ready=readResearchFile("intraday-paper-5m.json",null).then(saved=>{
    if(saved?.config?.symbol==="SOXL"&&typeof saved.config.enabled==="boolean"){
      config=saved.config;history=Array.isArray(saved.history)?saved.history:[];
      report=saved.report||null;baseline=saved.baseline||null;lastSlot=saved.lastSlot||null;
      if(baseline&&!baseline.source)baseline={...baseline,source:"Yahoo Finance · geçmiş test, Atlas canlı verisi değil"};
    }
  });
  const save=()=>writeResearchFile("intraday-paper-5m.json",{config,history,report,baseline,lastSlot});
  const results=(bars,opts)=>METHODS.map(m=>simulateFiveMinute(bars,m,config.risk,opts));
  function merge(bars){
    const all=[...new Map([...history,...bars].map(b=>[b.time,b])).values()].sort((a,b)=>a.time.localeCompare(b.time));
    validateBars(all);
    const startDate=marketClock(new Date(config.startAt)).date;
    for(let i=1;i<all.length;i++){
      const a=all[i-1],b=all[i];
      if(a.date===b.date||b.date<startDate)continue;
      const d=new Date(a.date+"T12:00:00Z");d.setUTCDate(d.getUTCDate()+1);
      while(d.toISOString().slice(0,10)<b.date){
        const date=d.toISOString().slice(0,10);
        if(date>=startDate&&marketSession(date).open)throw Error("İleriye dönük seans verisi eksik");
        d.setUTCDate(d.getUTCDate()+1);
      }
    }
    if(new Set(all.map(b=>b.date)).size>150)throw Error("150 seans sınırına ulaşıldı");
    return all;
  }
  async function tick(){
    await ready;if(!config.enabled||running)return;
    const now=Date.now(),c=marketClock(new Date(now)),s=marketSession(c.date),end=s.early?780:960;
    if(!s.open||c.minute<575||c.minute>end+5||now-lastAttempt<60000)return;
    const expected=570+Math.floor((Math.min(c.minute,end)-570)/5)*5;
    const slot=c.date+"/"+expected;if(slot===lastSlot)return;
    running=true;lastAttempt=now;
    try{
      const bars=await loader({now}),last=bars.at(-1);
      if(!last||last.date!==c.date||marketClock(new Date(last.end)).minute!==expected)
        throw Error("Son tamamlanan 5 dk mum henüz kaynakta yok");
      const merged=merge(bars);
      const active=merged.filter(b=>Date.parse(b.time)>=Date.parse(config.startAt));
      const result=results(merged,{...config,startAt:config.startAt});
      history=merged;report={results:result,barEnd:last.end,checkedAt:new Date().toISOString(),
        sessions:new Set(active.map(b=>b.date)).size};
      lastSlot=slot;await save();
    }catch(error){report={...(report?.results?report:{}),error:String(error.message).slice(0,150),checkedAt:new Date().toISOString()};await save()}
    finally{running=false}
  }
  const timer=enabledTimer?setInterval(()=>{tick().catch(()=>{})},30000):null;timer?.unref();
  return {
    async status(){await ready;return {config,report,baseline,running}},
    async start(body){
      await ready;if(config.enabled||running)throw Error("5 dk paper oturumu zaten etkin");
      const risk=normalizeRiskSettings(body.risk||{}),feeBps=Number(body.feeBps??2),slippageBps=Number(body.slippageBps??5);
      if(![feeBps,slippageBps].every(n=>Number.isFinite(n)&&n>=0&&n<=100))throw Error("Geçersiz maliyet");
      running=true;
      try{
        const bars=await loader();if(bars.length<100)throw Error("Yeterli geçmiş veri yok");
        const baseResults=METHODS.map(m=>simulateFiveMinute(bars,m,risk,{feeBps,slippageBps}));
        config={enabled:true,symbol:"SOXL",source:"atlas-visible-v1",startAt:new Date().toISOString(),risk,feeBps,slippageBps};
        history=bars;report=null;lastSlot=null;lastAttempt=0;
        const dates=new Set(bars.map(b=>b.date)),excludedSessions=[];
        const d=new Date(bars[0].date+"T12:00:00Z");
        while(d.toISOString().slice(0,10)<=bars.at(-1).date){
          const date=d.toISOString().slice(0,10);
          if(marketSession(date).open&&!dates.has(date))excludedSessions.push(date);
          d.setUTCDate(d.getUTCDate()+1);
        }
        baseline={from:bars[0].time,to:bars.at(-1).end,sessions:dates.size,excludedSessions,bars:bars.length,source:"Atlas görünür grafik · yerel yakalama",results:baseResults};
        await save();return config;
      }finally{running=false}
    },
    async stopSession(){await ready;if(running)throw Error("Hesaplama sürüyor");config={...config,enabled:false};await save();return config},
    stop(){if(timer)clearInterval(timer)}
  };
}
