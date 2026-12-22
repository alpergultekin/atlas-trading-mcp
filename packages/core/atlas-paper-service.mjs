import {buildAtlasGroups,atlasWindow,simulateExtended} from "./atlas-paper.mjs";
import {simulateFiveMinute} from "./intraday-paper.mjs";
import {normalizeRiskSettings} from "./paper-engine.mjs";
import {marketClock,marketSession,readResearchFile,writeResearchFile} from "./research-schedule.mjs";

const kinds=["pre","regular","post"];
function checkCoverage(groups,startAt,now){
  const start=marketClock(new Date(Math.floor(Date.parse(startAt)/300000)*300000)),end=marketClock(new Date(now));
  const byKey=new Map(groups.map(g=>[g.date+"/"+g.kind,g]));
  const date=new Date(start.date+"T12:00:00Z");
  while(date.toISOString().slice(0,10)<=end.date){
    const day=date.toISOString().slice(0,10),session=marketSession(day);
    if(session.open){
      const windows=[["pre",240,570],["regular",570,session.early?780:960],...(!session.early?[["post",960,1200]]:[])];
      for(const [kind,a,z] of windows){
        const from=day===start.date?Math.max(a,start.minute):a;
        const to=day===end.date?Math.min(z,Math.floor(end.minute/5)*5):z;
        if(to<=from)continue;
        const g=byKey.get(day+"/"+kind);
        if(!g?.contiguous||g.bars[0].minute!==from||g.bars.at(-1).minute+5!==to)
          throw Error("Atlas 5 dk gözlemi eksik · "+day+" · "+kind);
      }
    }
    date.setUTCDate(date.getUTCDate()+1);
  }
}
export function createAtlasPaperService({enabledTimer=false}={}){
  let config={enabled:false,symbol:"SOXL",startAt:null},history=[],report=null,running=false,lastAttempt=0,lastSlot=null;
  const ready=readResearchFile("atlas-paper.json",null).then(s=>{
    if(s?.config?.symbol==="SOXL"&&typeof s.config.enabled==="boolean"){
      config=s.config;history=Array.isArray(s.history)?s.history:[];report=s.report||null;lastSlot=s.lastSlot||null;
    }
  });
  const save=()=>writeResearchFile("atlas-paper.json",{config,history,report,lastSlot});
  async function tick(){
    await ready;if(!config.enabled||running)return;
    const now=Date.now(),slot=Math.floor(now/300000);
    if(slot===lastSlot||now-lastAttempt<30000)return;
    running=true;lastAttempt=now;
    try{
      const archive=await readResearchFile("atlas-chart-history.json",[]);
      if(!Array.isArray(archive))throw Error("Atlas grafik arşivi geçersiz");
      const map=new Map([...history,...archive.filter(x=>x.symbol==="SOXL")].map(x=>[x.bucket,x]));
      const lower=Math.floor(Date.parse(config.startAt)/300000)*300000;
      const observations=[...map.values()].filter(x=>Date.parse(x.bucket)>=lower&&Date.parse(x.bucket)+300000<=now);
      const groups=buildAtlasGroups(observations,config.startAt,now);
      checkCoverage(groups,config.startAt,now);
      const regular=groups.filter(g=>g.kind==="regular").flatMap(g=>g.bars.map(b=>({...b,date:g.date,sessionEnd:b.minute+5===g.end})));
      const results=[
        ...["orb5","vwap5"].map(m=>({...simulateFiveMinute(regular,m,config.risk,{feeBps:config.feeBps,slippageBps:config.regularSlippageBps,startAt:config.startAt}),kind:"regular"})),
        ...["pre","post"].flatMap(kind=>["breakout","reversion"].map(method=>
          simulateExtended(groups,kind,method,config.risk,{feeBps:config.feeBps,slippageBps:config.extendedSlippageBps,startAt:config.startAt})))
      ];
      history=observations;
      if(new Set(groups.map(g=>g.date)).size>120)throw Error("120 seans arşiv sınırına ulaşıldı");
      report={results,checkedAt:new Date(now).toISOString(),bars:groups.reduce((n,g)=>n+g.bars.length,0),
        lastBar:groups.at(-1)?.bars.at(-1)?.end||null};
      lastSlot=slot;await save();
    }catch(error){
      report={...(report?.results?report:{}),error:String(error.message).slice(0,150),checkedAt:new Date(now).toISOString()};
      await save();
    }finally{running=false}
  }
  const timer=enabledTimer?setInterval(()=>{tick().catch(()=>{})},30000):null;timer?.unref();
  return {
    async status(){
      await ready;
      const archive=await readResearchFile("atlas-chart-history.json",[]);
      const latest=Array.isArray(archive)?archive.filter(x=>x.symbol==="SOXL").at(-1):null;
      return {config,report,running,latest:latest?{capturedAt:latest.capturedAt,price:latest.price,volume:latest.volume,sourceTimestamp:null}:null};
    },
    async start(body){
      await ready;if(config.enabled||running)throw Error("Atlas paper zaten etkin");
      const risk=normalizeRiskSettings(body.risk||{}),feeBps=Number(body.feeBps??2),
        regularSlippageBps=Number(body.regularSlippageBps??5),extendedSlippageBps=Number(body.extendedSlippageBps??25);
      if(![feeBps,regularSlippageBps,extendedSlippageBps].every(n=>Number.isFinite(n)&&n>=0&&n<=100))throw Error("Geçersiz maliyet");
      const archive=await readResearchFile("atlas-chart-history.json",[]);
      const latest=Array.isArray(archive)?archive.filter(x=>x.symbol==="SOXL").at(-1):null;
      if(!latest||Date.now()-Date.parse(latest.capturedAt)>120000)throw Error("Önce canlı SOXL Atlas grafiğine bağlan");
      config={enabled:true,symbol:"SOXL",startAt:new Date().toISOString(),risk,feeBps,regularSlippageBps,extendedSlippageBps};
      history=[];report=null;lastSlot=null;lastAttempt=0;await save();return config;
    },
    async stopSession(){await ready;if(running)throw Error("Hesaplama sürüyor");config={...config,enabled:false};await save();return config},
    stop(){if(timer)clearInterval(timer)}
  };
}
