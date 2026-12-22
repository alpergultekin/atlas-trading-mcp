import {parseLocaleNumber} from "./atlas-parser.mjs";

export function parseAtlasVisibleChart(p,now=Date.now()){
  if(p?.schema!=="atlas.visible-chart.v1"||p.pageOrigin!=="https://atlas.getmidas.com"||
    !/^[A-Z][A-Z0-9.-]{0,11}$/.test(p.symbol||"")||p.interval!=="5m"||p.currency!=="USD")
    throw Error("Geçersiz Atlas grafik kaydı");
  const time=Date.parse(p.capturedAt);
  if(!Number.isFinite(time)||Math.abs(now-time)>120000)throw Error("Grafik yakalama zamanı eski");
  for(const k of ["price","open","high","low","close","volume"])
    if(typeof p[k]!=="string"||p[k].length>64)throw Error("Geçersiz grafik alanı");
  const price=parseLocaleNumber(p.price),open=parseLocaleNumber(p.open),high=parseLocaleNumber(p.high),
    low=parseLocaleNumber(p.low),close=parseLocaleNumber(p.close);
  const v=p.volume.trim().match(/^(\d[\d.,]*)\s*([KMB])?$/i);
  const volume=v?parseLocaleNumber(v[1])*({K:1000,M:1000000,B:1000000000}[v[2]?.toUpperCase()]||1):null;
  if(![price,open,high,low,close].every(n=>Number.isFinite(n)&&n>0)||
    high<Math.max(open,close)||low>Math.min(open,close)||Math.abs(price-close)>0.020001||
    !Number.isFinite(volume)||volume<0)throw Error("Grafik fiyatı veya hacmi doğrulanamadı");
  return {schema:"atlas.chart-observation.v1",source:"midas-atlas-visible-chart",symbol:p.symbol,
    interval:"5m",currency:"USD",capturedAt:new Date(time).toISOString(),sourceTimestamp:null,
    bucket:new Date(Math.floor(time/300000)*300000).toISOString(),price,open,high,low,close,volume};
}
