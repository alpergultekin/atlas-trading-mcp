import { configuredLocalProvider } from "./local-model.mjs";
import { loadSwingResearch, researchCouncil, positionContext } from "./swing-research.mjs";
import { configuredGeminiProvider, configuredOptionalProviders, configuredProviders, readOpenRouterKey } from "./council-service.mjs";
import { dueSlot, normalizeSchedule, readResearchFile, writeResearchFile } from "./research-schedule.mjs";

export function createResearchService({getSnapshot,getQuotes,scheduleEnabled=false}) {
  let config=normalizeSchedule(),report=null,running=false,progress=null,onDemand=false,launching=false;
  const ready=Promise.all([
    readResearchFile("research-schedule.json",{}).then(x=>{config=normalizeSchedule(x)}),
    readResearchFile("research-portfolio.json",null).then(x=>{report=x})
  ]);
  async function providers(){
    const [key,google,optional,local]=await Promise.all([readOpenRouterKey(),configuredGeminiProvider(),configuredOptionalProviders(),configuredLocalProvider()]);
    return [google,...configuredProviders({OPENROUTER_API_KEY:key}),...optional,local].filter(Boolean);
  }
  async function analyze(symbol, models){
    const [snapshot,quotes]=await Promise.all([getSnapshot(),getQuotes()]);
    const visible=quotes.connected && !quotes.stale ? quotes.snapshot?.quotes?.find(q=>q.symbol===symbol && q.currency==="USD") : null;
    const position=snapshot.connected && !snapshot.stale ? snapshot.snapshot?.positions?.find(p=>p.symbol===symbol && p.currency==="USD") : null;
    const q=visible||position;
    const capturedAt=visible?(visible.capturedAt||quotes.snapshot.capturedAt):snapshot.snapshot?.capturedAt;
    const atlasQuote=q?{price:q.price,ageMs:Date.now()-Date.parse(capturedAt),capturedAt}:null;
    const plan=await loadSwingResearch(symbol,{atlasQuote});
    const council=await researchCouncil(plan,models || await providers());
    const costPosition=snapshot.snapshot?.positions?.find(p=>p.symbol===symbol && p.currency==="USD");
    plan.positionContext=positionContext(plan,costPosition,{capturedAt:snapshot.snapshot?.capturedAt,stale:snapshot.stale});
    return {plan,council,analyzedAt:new Date().toISOString()};
  }
  async function single(symbol){
    await ready;
    if(running||onDemand||launching)throw Error("Başka bir analiz sürüyor");
    onDemand=true;
    try{return await analyze(symbol)}finally{onDemand=false}
  }
  async function portfolio(){
    await ready;
    if(running||onDemand)return false;
    const snapshot=await getSnapshot();
    const symbols=[...new Set((snapshot.snapshot?.positions||[]).filter(p=>p.currency==="USD").map(p=>p.symbol))].slice(0,100);
    if(!symbols.length)throw Error("Atlas ABD pozisyon listesi bulunamadı");
    running=true;progress={done:0,total:symbols.length};
    report={startedAt:new Date().toISOString(),snapshotCapturedAt:snapshot.snapshot.capturedAt,snapshotStale:snapshot.stale,rows:[]};
    try{
      const models=await providers();
      for(const symbol of symbols){
        try{report.rows.push(await analyze(symbol,models))}
        catch(error){report.rows.push({symbol,error:String(error.message||"Analiz başarısız").slice(0,150)})}
        progress.done++;
        await writeResearchFile("research-portfolio.json",report);
      }
      report.finishedAt=new Date().toISOString();
      await writeResearchFile("research-portfolio.json",report);
    }catch(error){report.error=String(error.message).slice(0,150);await writeResearchFile("research-portfolio.json",report)}
    finally{running=false;progress=null}
    return true;
  }
  async function tick(){
    await ready;
    const slot=dueSlot(new Date(),config);
    if(!slot||slot===config.lastSlot||running||onDemand||launching)return;
    config.lastSlot=slot;
    await writeResearchFile("research-schedule.json",config);
    try { await portfolio(); } catch(error) {
      const now=new Date().toISOString();
      report={startedAt:now,finishedAt:now,rows:[],error:String(error.message||"Zamanlanmış tarama başarısız").slice(0,150)};
      await writeResearchFile("research-portfolio.json",report);
    }
  }
  const timer=scheduleEnabled?setInterval(()=>{tick().catch(()=>{})},30000):null;
  timer?.unref();
  return {
    async single(symbol){return single(symbol)},
    async startPortfolio(){
      await ready;if(running||onDemand||launching)return false;
      launching=true;
      try{
        const s=await getSnapshot();if(!s.snapshot?.positions?.length)throw Error("Atlas pozisyonları bulunamadı");
        void portfolio().catch(()=>{}).finally(()=>{launching=false});return true;
      }catch(error){launching=false;throw error}
    },
    async status(){await ready;return {config,report,running,onDemand,progress}},
    async setSchedule(value){await ready;config=normalizeSchedule({...config,enabled:value.enabled,frequency:value.frequency});await writeResearchFile("research-schedule.json",config);return config},
    stop(){if(timer)clearInterval(timer)}
  };
}
