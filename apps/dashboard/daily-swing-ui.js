import {watchPaperTrades,watchLongLevels,publishTradeAlert} from "/notifications.mjs";
const $=s=>document.querySelector(s);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const usd=n=>Number.isFinite(n)?"$"+n.toFixed(2):"—";
const pct=n=>Number.isFinite(n)?(n>0?"+":"")+n.toFixed(2)+"%":"—";
const time=t=>new Date(t).toLocaleString("tr-TR",{timeZone:"America/New_York",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit"});
const names={vwap:"VWAP dönüşü",orb:"ORB geri test",sweep:"Likidite süpürme","rsi-bb":"RSI / Bollinger",grid:"Sınırlı grid"};
const directions={up:"Yukarı senaryo izle",down:"Aşağı riskini incele",mixed:"Bekle",stale:"Veri eski"};
async function api(service,op,body){
  const r=await fetch("/api/"+service+"/"+op,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const d=await r.json();if(!r.ok)throw Error(d.error||"İstek başarısız");return d;
}
function symbol(id){const s=$(id).value.trim().toUpperCase();if(!/^[A-Z][A-Z0-9.-]{0,11}$/.test(s))throw Error("Geçersiz ABD sembolü");return s}
function renderDaily(r){
  const rows=r.candles.map((b,i)=>'<tr><td>'+String(i+1)+' · '+esc(time(b.end))+'</td><td>'+usd(b.open)+'</td><td>'+usd(b.high)+'</td><td>'+usd(b.low)+'</td><td>'+usd(b.close)+'</td><td class="'+(b.changePct>=0?"return-pos":"return-neg")+'">'+pct(b.changePct)+'</td><td>'+esc(b.volume.toLocaleString("tr-TR"))+'</td></tr>').join("");
  const cards=[["Son kapanış",usd(r.price)],["Yön",directions[r.direction]],["6 mum değişimi",pct(r.changePct)],["ADX 14",r.adx14??"—"],["EMA 20",usd(r.ema20)],["Hacim / 20 mum",r.volumeRatio===null?"—":r.volumeRatio.toFixed(2)+"×"]].map(([k,v])=>'<div class="research-metric"><span>'+esc(k)+'</span><strong>'+esc(v)+'</strong></div>').join("");
  $("#daily-result").innerHTML='<div class="research-metrics">'+cards+'</div><div class="research-box"><p>'+esc(r.symbol)+' · '+esc(time(r.asOf))+' New York · '+esc(r.source)+'</p><p>Yukarı mum '+r.up+'/6 · Aşağı mum '+r.down+'/6 · Yükselen tepe/dip '+r.hhhl+'/5 · Düşen tepe/dip '+r.lhll+'/5</p><p>6 mum aralığı '+usd(r.support)+' – '+usd(r.resistance)+' · ATR stop senaryosu '+usd(r.stopScenario)+'</p><p>'+(r.crossedSession?'Mumlar seans sınırını geçiyor. Toplam değişime gece farkı dahildir.':'')+'</p></div><div class="table-wrap"><table><thead><tr><th>Kapanış NY</th><th>Açılış</th><th>Yüksek</th><th>Düşük</th><th>Kapanış</th><th>Değişim</th><th>Hacim</th></tr></thead><tbody>'+rows+'</tbody></table></div>';
}
$("#daily-form").addEventListener("submit",async e=>{
  e.preventDefault();const status=$("#daily-status");status.textContent="Mumlar inceleniyor…";
  try{const r=await api("daily-swing","analyze",{symbol:symbol("#daily-symbol"),interval:Number($("#daily-interval").value)});renderDaily(r);status.textContent="Analiz tamamlandı."}
  catch(err){status.textContent=err.message}
});
$("#daily-save").addEventListener("click",async()=>{
  try{await api("daily-swing","configure",{symbol:symbol("#daily-symbol"),interval:Number($("#daily-interval").value),enabled:$("#daily-enabled").checked});$("#daily-status").textContent="İzleme ayarı kaydedildi."}
  catch(err){$("#daily-status").textContent=err.message}
});
function risk(){
  try{return JSON.parse(localStorage.getItem("atlas-risk-settings")||"{}")||{}}catch{return {}}
}
function strategyOptions(){
  return {symbol:symbol("#strategy-symbol"),method:$("#strategy-method").value,enabled:$("#strategy-enabled").checked,
    feeBps:Number($("#strategy-fee").value),slippageBps:Number($("#strategy-slip").value),risk:risk()};
}
function resultTable(results){
  return '<div class="table-wrap"><table><thead><tr><th>Yöntem</th><th>Getiri</th><th>Azami düşüş</th><th>Kapanan</th><th>Son değer</th></tr></thead><tbody>'+results.map(r=>'<tr><td>'+esc(names[r.method])+'</td><td>'+pct(r.returnPct)+'</td><td>'+pct(r.maxDrawdownPct)+'</td><td>'+r.closedTrades+'</td><td>'+usd(r.equity)+'</td></tr>').join("")+'</tbody></table></div>';
}
function trades(r){
  return '<details class="research-box"><summary>'+esc(names[r.method])+' · İşlem günlüğü</summary><div class="table-wrap"><table><thead><tr><th>Zaman NY</th><th>Yön</th><th>Fiyat</th><th>Gerekçe</th><th>Kâr/zarar</th></tr></thead><tbody>'+r.trades.map(t=>'<tr><td>'+esc(time(t.time))+'</td><td>'+esc(t.side==="buy"?"Sanal al":"Sanal sat")+'</td><td>'+usd(t.price)+'</td><td>'+esc(t.reason)+'</td><td>'+usd(t.pnl)+'</td></tr>').join("")+'</tbody></table></div></details>';
}
$("#strategy-form").addEventListener("submit",async e=>{
  e.preventDefault();const status=$("#strategy-status");status.textContent="Geçmiş mumlar simüle ediliyor…";
  try{
    const c=await api("paper-strategies","compare",strategyOptions());
    $("#strategy-result").innerHTML='<div class="research-box"><h3>'+esc(c.symbol)+' · Geçmiş paper karşılaştırması</h3><p>'+esc(time(c.from))+' – '+esc(time(c.to))+' NY. Her yöntem ayrı sermaye kullanır.</p>'+resultTable(c.results)+'</div>'+c.results.map(trades).join("");
    status.textContent="Karşılaştırma tamamlandı. Geçmiş performans gelecek getiriyi garanti etmez.";
  }catch(err){status.textContent=err.message}
});
$("#strategy-save").addEventListener("click",async()=>{
  try{const o=strategyOptions();await api("paper-strategies","configure",o);$("#strategy-status").textContent=o.enabled?"Otomatik paper başladı. Yeni başlangıç kaydedildi.":"Otomatik paper kapatıldı."}
  catch(err){$("#strategy-status").textContent=err.message}
});
let init=false,lastPaperCheck=null,lastDailyCheck=null;
async function refresh(){
  try{
    const [d,p]=await Promise.all([api("daily-swing","status"),api("paper-strategies","status")]);
    if(p.report?.result)watchPaperTrades("paper-strategy",p.config.startAt,[p.report.result]);
    if(!init){
      $("#daily-symbol").value=d.config.symbol;$("#daily-interval").value=String(d.config.interval);$("#daily-enabled").checked=d.config.enabled;
      $("#strategy-symbol").value=p.config.symbol;$("#strategy-method").value=p.config.method;$("#strategy-enabled").checked=p.config.enabled;
      $("#strategy-fee").value=p.config.feeBps??2;$("#strategy-slip").value=p.config.slippageBps??5;init=true;
    }
    const riskInfo=risk();
    $("#strategy-risk").textContent="Dashboard risk ayarları · Sermaye $"+(riskInfo.capital??100)+" · Emir üst sınırı $"+(riskInfo.maxOrderValue??100)+" · Günlük zarar %"+(riskInfo.maxDailyLossPercent??3)+" · Stop %"+(riskInfo.stopLossPercent??3)+". Kaydetme sırasında bu ayarlar paper oturumuna alınır.";
    if(d.report?.result&&d.report.result.asOf!==lastDailyCheck){lastDailyCheck=d.report.result.asOf;renderDaily(d.report.result);$("#daily-status").textContent="Otomatik izleme güncellendi."}
    if(d.report?.error)$("#daily-status").textContent=d.report.error;
    if(p.report?.result&&p.report.checkedAt!==lastPaperCheck){
      lastPaperCheck=p.report.checkedAt;
      $("#strategy-result").innerHTML='<div class="research-box"><h3>Otomatik paper · '+esc(names[p.report.result.method])+'</h3><p>Son mum '+esc(time(p.report.barEnd))+' NY</p>'+resultTable([p.report.result])+'</div>'+trades(p.report.result);
      $("#strategy-status").textContent="Paper oturumu güncellendi.";
    }
    if(p.report?.error)$("#strategy-status").textContent=p.report.error;
  }catch(err){$("#strategy-status").textContent=err.message}
}
refresh();setInterval(refresh,30000);

let parallelStamp=null;
async function refreshParallel(){
  try{
    const p=await api("paper-parallel","status"),c=p.config;
    $("#parallel-start").disabled=c.enabled||p.running;
    $("#parallel-stop").disabled=!c.enabled||p.running;
    const label=c.enabled?"Paralel paper etkin":"Paralel paper durdu";
    const start=c.startAt?" · Başlangıç "+time(c.startAt)+" NY":"";
    $("#parallel-status").textContent=label+start+(p.report?.error?" · "+p.report.error:!p.report?.results&&c.enabled?" · İlk tamamlanan seans mumu bekleniyor":"");
    const r=p.report;
    if(r?.results)watchPaperTrades("paper-parallel",c.startAt,r.results);
    if(r?.results&&r.checkedAt!==parallelStamp){
      parallelStamp=r.checkedAt;
      $("#parallel-result").innerHTML='<p>İzlenen seans '+esc(r.sessions)+' / hedef 30–60 · Son mum '+esc(time(r.barEnd))+' NY</p>'+resultTable(r.results)+r.results.map(trades).join("");
    }
  }catch(err){$("#parallel-status").textContent=err.message}
}
$("#parallel-start").addEventListener("click",async()=>{
  const button=$("#parallel-start");button.disabled=true;
  try{
    await api("paper-parallel","start",{risk:risk(),feeBps:Number($("#strategy-fee").value),slippageBps:Number($("#strategy-slip").value)});
    $("#parallel-result").innerHTML="";parallelStamp=null;await refreshParallel();
  }catch(err){$("#parallel-status").textContent=err.message;button.disabled=false}
});
$("#parallel-stop").addEventListener("click",async()=>{
  try{await api("paper-parallel","stop",{});await refreshParallel()}
  catch(err){$("#parallel-status").textContent=err.message}
});
refreshParallel();setInterval(refreshParallel,30000);

async function checkPremarket(){
  const button=$("#premarket-check"),status=$("#premarket-status"),result=$("#premarket-result");
  button.disabled=true;status.textContent="Seans öncesi veri kontrol ediliyor…";result.innerHTML="";
  try{
    const response=await fetch("/api/soxl-premarket"),r=await response.json();
    if(!response.ok)throw Error(r.error||"Veri alınamadı");
    if(r.status==="outside"){status.textContent="Şu anda ABD seans öncesi saatleri dışında.";return}
    if(r.status==="unavailable"){status.textContent="Bugüne ait seans öncesi veri yok.";return}
    status.textContent=(r.status==="stale"?"Veri eski · ":"")+r.decision;
    const cards=[["Son fiyat",usd(r.price)],["Önceki kapanış",usd(r.previousClose)],["Değişim",pct(r.changePct)],["Son 6 mum",pct(r.recentSixChangePct)],["Aralık",usd(r.low)+" – "+usd(r.high)],["Hacim",r.volume===null?"Doğrulanamadı":r.volume.toLocaleString("tr-TR")]];
    result.innerHTML='<div class="research-metrics">'+cards.map(([k,v])=>'<div class="research-metric"><span>'+esc(k)+'</span><strong>'+esc(v)+'</strong></div>').join("")+'</div><p>'+esc(time(r.asOf))+' NY · '+esc(r.source)+'</p>';
  }catch(err){status.textContent=err.message}
  finally{button.disabled=false}
}
$("#premarket-check").addEventListener("click",checkPremarket);
checkPremarket();

names.orb5="5 dk ORB";names.vwap5="5 dk VWAP";
let intraStamp=null;
async function refreshIntraday(){
  const status=$("#intra-status");
  try{
    const p=await api("intraday-paper","status"),c=p.config;
    $("#intra-start").disabled=c.enabled||p.running;$("#intra-stop").disabled=!c.enabled||p.running;
    status.textContent=(c.enabled?"5 dk paper etkin":"5 dk paper durdu")+
      (c.startAt?" · Başlangıç "+time(c.startAt)+" NY":"")+
      (p.report?.error?" · "+p.report.error: c.enabled&&!p.report?" · İlk tamamlanan mum bekleniyor":"");
    const stamp=JSON.stringify([c.startAt,p.report?.checkedAt,c.enabled]);
    if(p.report?.results)watchPaperTrades("intraday-paper",c.startAt,p.report.results);
    if(stamp!==intraStamp){
      intraStamp=stamp;let html="";
      if(p.baseline){const b=p.baseline;html+='<h4>Geçmiş test</h4><p>'+esc(b.sessions)+' seans · '+esc(b.bars)+' mum · '+esc(b.source||"Kaynak belirtilmemiş")+'</p>'+(b.excludedSessions?.length?'<p>Eksik veri nedeniyle dışlanan seanslar · '+esc(b.excludedSessions.join(', '))+'</p>':'')+resultTable(b.results)}
      if(p.report?.results){const r=p.report;html+='<h4>İleriye dönük paper</h4><p>'+esc(r.sessions)+' seans · '+esc(time(r.barEnd))+' NY</p>'+resultTable(r.results)+r.results.map(trades).join("")}
      $("#intra-result").innerHTML=html;
    }
  }catch(err){status.textContent=err.message}
}
$("#intra-start").addEventListener("click",async()=>{
  $("#intra-start").disabled=true;
  try{await api("intraday-paper","start",{risk:risk(),feeBps:Number($("#strategy-fee").value),slippageBps:Number($("#strategy-slip").value)});await refreshIntraday()}
  catch(err){$("#intra-status").textContent=err.message;$("#intra-start").disabled=false}
});
$("#intra-stop").addEventListener("click",async()=>{
  try{await api("intraday-paper","stop",{});await refreshIntraday()}catch(err){$("#intra-status").textContent=err.message}
});
refreshIntraday();setInterval(refreshIntraday,30000);

let atlasPaperStamp=null;
async function refreshAtlasPaper(){
  const status=$("#atlas-paper-status");
  try{
    const p=await api("atlas-paper","status"),c=p.config;
    $("#atlas-paper-start").disabled=c.enabled||p.running;$("#atlas-paper-stop").disabled=!c.enabled||p.running;
    const fresh=p.latest&&Date.now()-Date.parse(p.latest.capturedAt)<120000;
    status.textContent=(c.enabled?"Atlas paper etkin":"Atlas paper durdu")+" · "+(fresh?"Yerel grafik aktarımı güncel":"Atlas grafiği bekleniyor")+
      (p.latest?" · Son yakalama "+time(p.latest.capturedAt)+" NY":"")+(p.report?.error?" · "+p.report.error:"");
    const stamp=JSON.stringify([c.startAt,p.report?.checkedAt,c.enabled]);
    if(p.report?.results){
      watchPaperTrades("atlas-paper",c.startAt,p.report.results);
      for(const result of p.report.results)if(result.openPosition)
        watchLongLevels({scope:"atlas-paper",sessionId:c.startAt,symbol:"SOXL",method:[result.kind,result.method].filter(Boolean).join(" · "),
          price:p.latest?.price,stop:result.openPosition.stop,target:result.openPosition.target,capturedAt:p.latest?.capturedAt});
    }
    if(stamp!==atlasPaperStamp){
      atlasPaperStamp=stamp;const r=p.report;
      $("#atlas-paper-result").innerHTML=r?.results?'<p>Gözlenen mum '+esc(r.bars)+(r.lastBar?" · Son "+esc(time(r.lastBar))+" NY":"")+'</p>'+
        r.results.map(x=>'<div class="research-box"><h4>'+esc(({pre:"Seans öncesi",regular:"Normal seans",post:"Seans sonrası"})[x.kind])+' · '+esc(({breakout:"Kırılım",reversion:"Ortalamaya dönüş",orb5:"ORB",vwap5:"VWAP"})[x.method])+'</h4>'+
        '<p>Getiri '+pct(x.returnPct)+' · Azami düşüş '+pct(x.maxDrawdownPct)+' · Kapanan '+esc(x.closedTrades)+' · Değer '+usd(x.equity)+'</p>'+
        (x.openPosition?'<p>Açık sanal pozisyon var.</p>':'')+
        (x.trades.length?'<details><summary>İşlem günlüğü</summary>'+trades({...x,method:""})+'</details>':'')+'</div>').join(""):'<p>İlk tamamlanan Atlas gözlemi bekleniyor.</p>';
    }
  }catch(err){status.textContent=err.message}
}
$("#atlas-paper-start").addEventListener("click",async()=>{
  $("#atlas-paper-start").disabled=true;
  try{await api("atlas-paper","start",{risk:risk(),feeBps:Number($("#strategy-fee").value),regularSlippageBps:Number($("#strategy-slip").value),extendedSlippageBps:25});await refreshAtlasPaper()}
  catch(err){$("#atlas-paper-status").textContent=err.message;$("#atlas-paper-start").disabled=false}
});
$("#atlas-paper-stop").addEventListener("click",async()=>{
  try{await api("atlas-paper","stop",{});await refreshAtlasPaper()}catch(err){$("#atlas-paper-status").textContent=err.message}
});
refreshAtlasPaper();setInterval(refreshAtlasPaper,10000);

let multiPaperStamp=null;
async function refreshMultiAssetPaper(){
  const status=$("#multi-asset-paper-status"),start=$("#multi-asset-paper-start"),stop=$("#multi-asset-paper-stop"),summary=$("#multi-asset-paper-summary");
  try{
    const p=await api("multi-asset-paper","status"),c=p.config,r=p.report,state=p.state;
    start.disabled=c.enabled||p.running;stop.disabled=!c.enabled||p.running;
    status.textContent=(r?.status||"Çoklu sembol paper durdu")+(r?.universe?.length?" · İzlenen "+r.universe.join(", "):"");
    const trades=r?.trades||state?.trades||[];
    if(c.enabled&&r?.position)watchLongLevels({scope:"multi-asset-paper",sessionId:c.startAt,symbol:r.position.symbol,method:"Atlas ORB",price:r.position.lastPrice,stop:r.position.stop,target:r.position.target,capturedAt:r.quoteCapturedAt});
    if(c.enabled&&state?.openPosition&&!r?.connected){
      publishTradeAlert({id:"multi-paper-feed/"+c.startAt+"/"+state.openPosition.symbol,level:"risk",title:"Açık paper pozisyonunda Atlas verisi eski",body:state.openPosition.symbol+" kotasyonu gelmiyor. Otomatik değerlendirme durdu, dashboard’dan manuel kontrol et."});
    }
    if(c.startAt&&trades.length)watchPaperTrades("multi-asset-paper",c.startAt,[{method:"ORB · çoklu sembol",trades}]);
    const stamp=JSON.stringify([c.startAt,r?.checkedAt,c.enabled,trades.length,c.risk?.capital,c.risk?.maxOrderValue,c.risk?.maxDailyLossPercent,c.risk?.stopLossPercent]);
    if(stamp!==multiPaperStamp){
      multiPaperStamp=stamp;
      const equity=Number.isFinite(r?.equity)?usd(r.equity):usd(c.risk?.capital??100);
      const cash=Number.isFinite(r?.cash)?usd(r.cash):usd(c.risk?.capital??100);
      const loss=Number.isFinite(r?.dailyLoss)?usd(r.dailyLoss):usd(0);
      const position=r?.position;
      const rows=trades.slice(0,12).map(t=>'<tr><td>'+esc(time(t.time))+'</td><td>'+esc(t.symbol)+'</td><td>'+esc(t.side==="buy"?"Sanal al":"Sanal sat")+'</td><td>'+esc(Number(t.quantity).toFixed(6))+'</td><td>'+usd(t.price)+'</td><td>'+usd(t.pnl||0)+'</td><td>'+esc(t.reason||"")+'</td></tr>').join("");
      summary.innerHTML='<div class="research-metrics"><div class="research-metric"><span>Sanal özsermaye</span><strong>'+equity+'</strong></div><div class="research-metric"><span>Nakit</span><strong>'+cash+'</strong></div><div class="research-metric"><span>Günlük zarar</span><strong>'+loss+' / '+usd((c.risk?.capital??100)*(c.risk?.maxDailyLossPercent??3)/100)+'</strong></div><div class="research-metric"><span>Açık pozisyon</span><strong>'+esc(position?position.symbol+" · "+Number(position.quantity).toFixed(6):"Yok")+'</strong></div></div><p class="field-hint">'+esc(r?.bars||"Atlas kotasyonu ve seans açılışı bekleniyor")+'</p>'+(trades.length?'<div class="table-wrap"><table><thead><tr><th>Zaman NY</th><th>Sembol</th><th>Yön</th><th>Adet</th><th>Fiyat</th><th>K/Z</th><th>Gerekçe</th></tr></thead><tbody>'+rows+'</tbody></table></div>':'<p class="field-hint">Henüz sanal işlem yok. Bir ORB sinyali oluşana kadar bot bekler.</p>');
    }
  }catch(err){status.textContent=err.message}
}
$("#multi-asset-paper-start").addEventListener("click",async()=>{
  const button=$("#multi-asset-paper-start");button.disabled=true;
  try{await api("multi-asset-paper","start",{risk:risk(),feeBps:Number($("#strategy-fee").value),slippageBps:Number($("#strategy-slip").value)});multiPaperStamp=null;await refreshMultiAssetPaper()}
  catch(err){$("#multi-asset-paper-status").textContent=err.message;button.disabled=false}
});
$("#multi-asset-paper-stop").addEventListener("click",async()=>{
  try{await api("multi-asset-paper","stop",{});await refreshMultiAssetPaper()}catch(err){$("#multi-asset-paper-status").textContent=err.message}
});
refreshMultiAssetPaper();setInterval(refreshMultiAssetPaper,10000);
