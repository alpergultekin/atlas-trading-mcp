const STORAGE_KEY="atlas-trade-alerts-v1";
const SEEN_KEY="atlas-trade-alert-seen-v1";
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function read(key,fallback){try{return JSON.parse(localStorage.getItem(key))??fallback}catch{return fallback}}
function save(key,value){try{localStorage.setItem(key,JSON.stringify(value))}catch{}}
function render(){
  const root=document.querySelector("#trade-alert-list");
  if(!root)return;
  const events=read(STORAGE_KEY,[]);
  root.replaceChildren();
  if(!events.length){const empty=document.createElement("p");empty.className="field-hint";empty.textContent="Henüz işlem uyarısı yok.";root.append(empty);return}
  for(const event of events.slice(0,8)){
    const item=document.createElement("article");
    item.className="trade-alert "+(event.level==="risk"?"risk":"signal");
    const text=document.createElement("div");
    const heading=document.createElement("strong");heading.textContent=event.title;
    const body=document.createElement("p");body.textContent=event.body;
    const time=document.createElement("small");time.textContent=new Date(event.at).toLocaleString("tr-TR");
    text.append(heading,body,time);item.append(text);root.append(item);
  }
}
export function publishTradeAlert({id,title,body,level="signal"}){
  if(!id||!title||!body)return false;
  const events=read(STORAGE_KEY,[]);
  if(events.some(e=>e.id===id))return false;
  const event={id,title:String(title).slice(0,120),body:String(body).slice(0,500),level,at:new Date().toISOString()};
  events.unshift(event);save(STORAGE_KEY,events.slice(0,60));render();
  if(typeof window!=="undefined"&&typeof window.Notification==="function"&&Notification.permission==="granted"){
    try{new Notification(event.title,{body:event.body,tag:event.id,renotify:false})}catch{}
  }
  return true;
}
export function watchPaperTrades(scope,sessionId,results){
  if(!sessionId||!Array.isArray(results))return;
  const seenState=read(SEEN_KEY,{});
  const key=scope+"/"+sessionId;
  const events=results.flatMap(result=>(result.trades||[]).map(t=>({result,trade:t})));
  const ids=events.map(({result,trade})=>[scope,sessionId,result.kind||"",result.method||"",trade.time,trade.side,trade.price].join("/"));
  if(!Array.isArray(seenState[key])){
    seenState[key]=ids.slice(-300);save(SEEN_KEY,seenState);return;
  }
  const seen=new Set(seenState[key]);
  for(let i=0;i<events.length;i++){
    const {result,trade}=events[i],id=ids[i];
    if(seen.has(id))continue;
    seen.add(id);
    const side=trade.side==="buy"?"alım":"satım";
    publishTradeAlert({id,title:"Paper "+side+" sinyali",
      body:[result.kind,result.method,trade.symbol||"SOXL",Number.isFinite(trade.quantity)?trade.quantity+" adet":null,
        Number.isFinite(trade.price)?"$"+trade.price.toFixed(2):null,trade.reason].filter(Boolean).join(" · ")+" · Gerçek emir gönderilmedi."});
  }
  seenState[key]=[...seen].slice(-300);save(SEEN_KEY,seenState);
}
export function riskProximity(price,stop,target,tolerancePct=0.5){
  if(!Number.isFinite(price)||price<=0)return null;
  const tolerance=tolerancePct/100;
  if(Number.isFinite(stop)&&stop>0&&price<=stop*(1+tolerance))
    return {level:"stop",value:stop,distancePct:Math.abs(price/stop-1)*100};
  if(Number.isFinite(target)&&target>0&&price>=target*(1-tolerance))
    return {level:"target",value:target,distancePct:Math.abs(price/target-1)*100};
  return null;
}
export function watchLongLevels({scope,sessionId,symbol,method="",price,stop,target,capturedAt}){
  const near=riskProximity(price,stop,target);
  if(!near)return false;
  return publishTradeAlert({id:["near",scope,sessionId,symbol,method,near.level].join("/"),level:"risk",
    title:near.level==="stop"?"Paper stop seviyesine yakın":"Paper hedef seviyesine yakın",
    body:[symbol,method,near.level==="stop"?"Stop":"Hedef","$"+near.value.toFixed(2),
      "Atlas görünür fiyat $"+price.toFixed(2),capturedAt?"Okuma "+new Date(capturedAt).toLocaleTimeString("tr-TR"):null,
      "Manuel olarak gözden geçir."].filter(Boolean).join(" · ")});
}
export function initTradeAlerts(){
  render();
  const button=document.querySelector("#enable-trade-notifications"),status=document.querySelector("#trade-alert-permission");
  if(!button||!status)return;
  const update=()=>{
    const available=typeof window!=="undefined"&&typeof window.Notification==="function";
    button.disabled=!available||Notification.permission==="granted";
    status.textContent=!available?"Tarayıcı bildirimi desteklenmiyor. Uygulama içi uyarılar açık.":
      Notification.permission==="granted"?"Tarayıcı bildirimleri açık. Dashboard açıkken izlenir.":
      Notification.permission==="denied"?"Tarayıcı izni kapalı. Uygulama içi uyarılar açık.":
      "Bildirim izni kapalı. Uygulama içi uyarılar açık.";
  };
  button.addEventListener("click",async()=>{
    if(typeof window==="undefined"||typeof window.Notification!=="function")return;
    try{await Notification.requestPermission()}catch{}
    update();
  });
  update();
}

if(typeof document!=="undefined"){
  if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",initTradeAlerts,{once:true});
  else queueMicrotask(initTradeAlerts);
}
