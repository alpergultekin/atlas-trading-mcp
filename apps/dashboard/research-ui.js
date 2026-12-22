const $=s=>document.querySelector(s);
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const usd=n=>Number.isFinite(n)?"$"+n.toFixed(2):"—";
const pct=n=>Number.isFinite(n)?(n>0?"+":"")+n.toFixed(1)+"%":"—";
const trend={up:"Yukarı",down:"Aşağı",mixed:"Karışık"};
const action={BUY:"Koşullu alım",SELL:"Çıkışı değerlendir",HOLD:"Bekle"};
const state={consensus:"Ortak karar",no_consensus:"Uzlaşma yok",insufficient_providers:"Yetersiz oy"};
const time=t=>t?new Date(t).toLocaleString("tr-TR",{timeZone:"Asia/Baku"}):"—";
async function api(path,body){
  const res=await fetch("/api/research/"+path,body===undefined?{}:{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
  const data=await res.json();
  if(!res.ok)throw Error(data.error||"İstek tamamlanamadı");
  return data;
}
function decision(r){
  if(r.council.status!=="consensus")return "HOLD";
  if(r.council.action==="BUY" && r.plan.stance!=="watch-entry")return "HOLD";
  return r.council.action;
}
function metric(label,value,note,cls=""){
  return '<div class="research-metric"><span>'+esc(label)+'</span><strong class="'+cls+'">'+esc(value)+'</strong><small>'+esc(note)+'</small></div>';
}
function detail(r){
  if(r.error)return '<div class="research-box"><p>'+esc(r.symbol)+' · '+esc(r.error)+'</p></div>';
  const p=r.plan,c=r.council,d=decision(r),levels=[
    ...p.resistances.slice().reverse().map(v=>({name:"Direnç",v,kind:"resistance"})),
    {name:"Fiyat",v:p.price,kind:"price"},
    ...p.supports.map(v=>({name:"Destek",v,kind:"support"})),
    ...(p.stop!==null?[{name:"Stop senaryosu",v:p.stop,kind:"stop"}]:[])
  ].sort((a,b)=>b.v-a.v);
  const max=Math.max(...levels.map(l=>l.v)),min=Math.min(...levels.map(l=>l.v)),span=max-min||1;
  const ladder=levels.map(l=>{
    const width=Math.round(14+86*(l.v-min)/span);
    const color=l.kind==="support"?"#32866e":l.kind==="stop"?"#bb626b":l.kind==="resistance"?"#c3954c":"#77aaff";
    return '<div class="research-level"><span>'+esc(l.name)+'</span><strong>'+usd(l.v)+'</strong><svg viewBox="0 0 100 8" height="8" preserveAspectRatio="none" aria-hidden="true"><rect width="'+width+'" height="8" rx="4" fill="'+color+'"/></svg></div>';
  }).join("");
  const votes=(c.runs||[]).map(run=>{
    const op=c.opinions?.find(o=>o.model===run.model && o.providerId===run.providerId);
    return '<details><summary>'+esc(run.model)+' · '+esc(op?action[op.action]:run.status==="invalid"?"Geçersiz yanıt":"Yanıt alınamadı")+'</summary><p>'+esc(op?.rationale||run.error||"Geçerli görüş yok.")+'</p>'+(op?'<p>Güven puanı '+esc(pct(op.confidence*100))+'</p>':"")+'</details>';
  }).join("");
  const pos=p.positionContext;
  const positionHtml=pos?'<div class="research-box"><h3>Pozisyon maliyetin</h3><p>Son Atlas maliyeti '+usd(pos.averageCost)+' · Fiyata göre getiri '+pct(pos.priceReturnPct)+'.</p><p>Teknik stop gerçekleşirse maliyete göre '+pct(pos.stopReturnPct)+' · Mevcut fiyattan stop mesafesi '+pct(pos.stopDistancePct)+'.</p><p>İlk dirençte maliyete göre getiri '+pct(pos.resistanceReturnPct)+'.</p><p>Stopta mevcut kârın geri verilecek kısmı '+pct(pos.profitGivebackPct)+'. Maliyet başa baş referansı '+usd(pos.averageCost)+'.</p><small>Atlas kaydı '+esc(time(pos.capturedAt))+' Bakü'+(pos.stale?' · Eski kayıt, maliyeti doğrula.':'.')+' Maliyet yalnızca yerel hesaplamada kullanılır.</small></div>':'<div class="research-box"><h3>Pozisyon maliyeti</h3><p>Atlas kaydında ortalama maliyet bulunamadı.</p></div>';
  const levelNote='<p>Destek '+(p.supportProvisional?'geçici':'pivot')+' · Direnç '+(p.resistanceProvisional?'geçici':'pivot')+'. '+(p.supportProvisional||p.resistanceProvisional?'Yakın günlük uçlar kesin dönüş noktası sayılmaz.':'Seviyeler günlük pivotlardan seçildi.')+'</p>';
  const ctx=p.marketContext||{},sessions={pre:"Seans öncesi",regular:"Normal seans",post:"Seans sonrası"};
  const intra=ctx.intraday||{},levelsText=a=>(a||[]).map(usd).join(' · ')||'Teyitli seviye yok';
  const intraHtml='<div class="research-box"><h3>Yakın seans seviyeleri</h3><p>15 dk normal seans pivotları · Destek '+levelsText(intra.supports)+' · Direnç '+levelsText(intra.resistances)+'. Bu seviyeler günlük swing teyidi taşımaz.</p></div>';
  const sessionRows=(ctx.sessions||[]).map(v=>'<tr><td>'+esc(v.date)+' · '+esc(sessions[v.session])+'</td><td>'+usd(v.close)+'</td><td>'+pct(v.changePct)+'</td><td>'+pct(v.vsPreviousClosePct)+'</td><td>'+esc(v.volume.toLocaleString("tr-TR"))+'</td></tr>').join("");
  const news=(ctx.news||[]).map(n=>'<li><a href="'+esc(n.url)+'" target="_blank" rel="noopener noreferrer">'+esc(n.title)+'</a><small> · '+esc(n.source)+' · '+esc(time(n.publishedAt))+'</small></li>').join("");
  const daily=(p.recentDays||[]).map(v=>'<tr><td>'+esc(v.date)+'</td><td>'+usd(v.close)+'</td><td>'+pct(v.changePct)+'</td></tr>').join("");
  const contextHtml='<div class="research-box"><h3>Son tamamlanan seanslar</h3><table><thead><tr><th>Tarih</th><th>Kapanış</th><th>Değişim</th></tr></thead><tbody>'+daily+'</tbody></table></div>'+
    '<div class="research-box"><h3>Seans içi ve seans dışı hareketler</h3><p>'+esc(ctx.sessionSource||"")+' · Son 5 gün. Değişim seans açılışına göre, önceki kapanış farkı ayrıca gösterilir.</p>'+
    (sessionRows?'<table><thead><tr><th>Seans</th><th>Son fiyat</th><th>Seans %</th><th>Önceki kapanış %</th><th>Hacim</th></tr></thead><tbody>'+sessionRows+'</tbody></table>':'<p>Seans verisi alınamadı veya bulunamadı.</p>')+'</div>'+
    '<div class="research-box"><h3>Son 7 günün haber başlıkları</h3><p>'+esc(ctx.newsSource||"")+' · Başlıklar tek başına fiyat hareketinin nedenini kanıtlamaz.</p>'+(news?'<ul>'+news+'</ul>':'<p>Haber başlığı alınamadı veya bulunamadı.</p>')+'</div>';
  return '<div class="research-heading"><div><h3>'+esc(p.symbol)+' · Swing değerlendirmesi</h3><p>Fiyat kaynağı '+esc(p.quoteSource)+' · '+esc(time(p.quoteTime))+' Bakü</p></div><span class="tag neutral">'+esc(state[c.status]||c.status)+'</span></div>'+
    '<div class="research-metrics">'+
    metric("Fiyat",usd(p.price),"Kaynak zamanı yukarıda")+
    metric(p.partial?"Kısa trend":"Ana trend",trend[p.trend]||"Karışık",p.partial?("SMA5 "+usd(p.sma5)+" · SMA20 "+usd(p.sma20)):("SMA50 "+usd(p.sma50)+" · SMA200 "+usd(p.sma200)),p.trend==="up"?"research-positive":p.trend==="down"?"research-negative":"research-neutral")+
    metric("Hacim farkı",pct(p.volumeChangePct),"Son tamamlanan gün / önceki 20 gün",p.volumeChangePct>=0?"research-positive":"research-negative")+
    metric("Konsey senaryosu",action[d],"Oy uyumu "+pct(c.agreement*100),d==="BUY"?"research-positive":d==="SELL"?"research-negative":"research-neutral")+
    '</div>'+(p.partial?'<p>Yalnızca '+esc(p.barCount)+' tamamlanmış günlük mum var. Uzun trend ve alım teyidi hesaplanmadı. Seviyeler geçicidir.</p>':'')+positionHtml+intraHtml+contextHtml+'<div class="research-box"><h3>Teknik seviyeler</h3>'+levelNote+ladder+'</div>'+
    '<div class="research-box"><h3>Koşullu işlem planı</h3><p>Fiyat desteğe geri çekilip teyit oluşursa koşullu giriş referansı '+usd(p.entry)+'. ATR14 '+usd(p.atr)+' üzerinden örnek stop '+usd(p.stop)+', 2R hedef '+usd(p.target)+'. İlk dirence göre ödül/risk '+(p.rewardRisk===null?"—":esc(p.rewardRisk)+"R")+'.</p><p>Alım senaryosu için yükselen trend, desteğe yakınlık, ortalamanın altında olmayan hacim, en az 2R ödül/risk ve konsey uyumu aranır. Koşullar sağlanmazsa bekle. Stop destek seviyesinin 0,5 ATR altındadır. Günlük kapanış destek altında kalırsa senaryo geçersizleşir. Stop gerçekleşme fiyatını garanti etmez.</p><p>Hacim ve seviyeler için son tamamlanan günlük mum '+esc(p.historyAsOf?.slice(0,10))+' kullanıldı. '+esc(p.method)+'</p></div>'+
    '<div class="research-box"><h3>Alternatif senaryolar</h3><p>'+ (p.breakout ? 'Kırılım için günlük kapanışın '+usd(p.breakout.trigger)+' üzerinde ve hacmin 20 günlük ortalamanın en az 1,2 katı olması izlenir. Örnek stop '+usd(p.breakout.stop)+', 2R hedef '+usd(p.breakout.target)+'.' : (p.partial?'Kısa geçmişte kırılım teyidi hesaplanmadı.':'Doğrulanmış direnç bulunamadı.'))+'</p><p>'+(p.invalidation!==null?'Günlük kapanış '+usd(p.invalidation)+' desteği altında kalırsa destek senaryosu geçersizleşir.':'Doğrulanmış destek bulunamadı.')+'</p></div>'+
    '<div class="research-box"><h3>Model görüşleri</h3><div class="research-votes">'+(votes||'<p>Geçerli model görüşü yok.</p>')+'</div></div>';
}
$("#research-form").addEventListener("submit",async e=>{
  e.preventDefault();
  const symbol=$("#research-symbol").value.trim().toUpperCase(),msg=$("#research-message"),button=e.currentTarget.querySelector("button");
  if(!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol)){msg.textContent="Geçerli bir ABD sembolü gir.";return}
  button.disabled=true;msg.textContent=symbol+" için günlük, seans ve haber verileri ile model görüşleri bekleniyor…";
  try{const r=await api("analyze",{symbol});$("#research-detail").innerHTML=detail(r);msg.textContent="Analiz tamamlandı. Emir oluşturulmadı."}
  catch(err){msg.textContent=err.message}
  finally{button.disabled=false}
});
let latestReport=null,initialized=false;
async function refresh(){
  try{
    const s=await api("status");latestReport=s.report;
    if(!initialized){$("#research-enabled").checked=s.config.enabled;$("#research-frequency").value=String(s.config.frequency);initialized=true}
    const status=$("#research-portfolio-status");
    status.textContent=s.running?"Değerlendirme sürüyor · "+s.progress.done+"/"+s.progress.total:
      s.report?"Son tarama "+time(s.report.startedAt)+" Bakü · "+(s.report.rows?.length||0)+" sembol"+(s.report.snapshotStale?" · Atlas listesi eski":"")+(s.report.error?" · "+s.report.error:""):"Henüz tarama yok.";
    $("#research-run-portfolio").disabled=s.running||s.onDemand;
    const rows=s.report?.rows||[];
    $("#research-portfolio-body").innerHTML=rows.length?rows.map((r,i)=>{
      if(r.error)return '<tr><td>'+esc(r.symbol)+'</td><td colspan="6">'+esc(r.error)+'</td><td>—</td></tr>';
      const p=r.plan,c=r.council,d=decision(r);
      return '<tr><td>'+esc(p.symbol)+'</td><td>'+usd(p.price)+'</td><td>'+esc(trend[p.trend])+'</td><td>'+pct(p.volumeChangePct)+'</td><td>'+usd(p.supports[0])+'</td><td>'+usd(p.resistances[0])+'</td><td>'+esc(action[d])+'</td><td><button data-row="'+i+'">Aç</button></td></tr>';
    }).join(""):'<tr><td colspan="8">Henüz rapor yok.</td></tr>';
  }catch(err){$("#research-portfolio-status").textContent=err.message}
}
$("#research-portfolio-body").addEventListener("click",e=>{
  const b=e.target.closest("[data-row]");if(!b)return;
  const r=latestReport?.rows?.[Number(b.dataset.row)];if(!r)return;
  $("#research-detail").innerHTML=detail(r);$("#research-symbol").value=r.plan.symbol;
  $("#research-message").textContent="Kaydedilmiş portföy analizi · "+time(r.analyzedAt);
  $("#research-panel").scrollIntoView({behavior:"smooth"});
});
$("#research-schedule").addEventListener("submit",async e=>{
  e.preventDefault();
  try{await api("schedule",{enabled:$("#research-enabled").checked,frequency:Number($("#research-frequency").value)});await refresh()}
  catch(err){$("#research-portfolio-status").textContent=err.message}
});
$("#research-run-portfolio").addEventListener("click",async()=>{
  try{await api("portfolio",{});await refresh()}catch(err){$("#research-portfolio-status").textContent=err.message}
});
refresh();setInterval(refresh,15000);
