export async function configuredLocalProvider(env=process.env,fetcher=fetch) {
  const model=(env.ATLAS_OLLAMA_MODEL||"").trim();
  if(!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,100}$/.test(model))return null;
  const base="http://127.0.0.1:11434";
  try{
    const res=await fetcher(base+"/api/tags",{signal:AbortSignal.timeout(1500),redirect:"error"});
    if(!res.ok)return null;
    const names=(await res.json()).models?.map(m=>m.name)||[];
    if(!names.includes(model)&&!names.includes(model+":latest"))return null;
  }catch{return null}
  return {
    providerId:"ollama",model:"ollama/"+model,
    async run(packet){
      const res=await fetcher(base+"/api/chat",{method:"POST",headers:{"Content-Type":"application/json"},signal:AbortSignal.timeout(45000),redirect:"error",
        body:JSON.stringify({model,stream:false,format:"json",messages:[
          {role:"system",content:"Analyze only the supplied data for a paper research scenario. Return JSON with action BUY, SELL or HOLD, symbol, rationale, confidence from 0 to 1, and nonempty evidence array. Return HOLD if uncertain."},
          {role:"user",content:JSON.stringify(packet)}
        ]})});
      if(!res.ok)throw Error("Local model unavailable");
      return JSON.parse((await res.json()).message?.content);
    }
  };
}
