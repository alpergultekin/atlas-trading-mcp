import {ATLAS_QUOTE_MAX_AGE_MS, evaluateSnapshotFreshness} from "./snapshot-status.mjs";

// Only merge fresh visible observations. Never refresh the age of a different quote.
export function mergeAtlasLiveQuotes(watchlist,archive,now=Date.now(),maxAgeMs=ATLAS_QUOTE_MAX_AGE_MS){
  const quotes=new Map();
  if(watchlist?.connected&&!watchlist.stale){
    for(const q of watchlist.snapshot?.quotes||[]){
      const capturedAt=watchlist.snapshot.capturedAt;
      quotes.set(q.symbol+"/"+(q.market||"?"),{...q,capturedAt,source:"Atlas takip listesi"});
    }
  }
  for(const x of Array.isArray(archive)?archive:[]){
    const age=now-Date.parse(x?.capturedAt);
    if(x?.source!=="midas-atlas-visible-chart"||x.currency!=="USD"||
      !/^[A-Z][A-Z0-9.-]{0,11}$/.test(x.symbol||"")||!Number.isFinite(x.price)||x.price<=0||
      !Number.isFinite(age)||age<0||age>maxAgeMs)continue;
    const key=x.symbol+"/US",old=quotes.get(key),unknown=x.symbol+"/?";
    if(old&&Date.parse(old.capturedAt)>=Date.parse(x.capturedAt))continue;
    const ambiguous=quotes.get(unknown);
    if(ambiguous?.currency==="USD")quotes.delete(unknown);
    quotes.set(key,{symbol:x.symbol,market:"US",currency:"USD",price:x.price,change:null,changeUnit:null,
      returns:{},capturedAt:x.capturedAt,source:"Atlas görünür grafik",ohlcv:{open:x.open,high:x.high,low:x.low,close:x.close,volume:x.volume}});
  }
  if(!quotes.size)return watchlist;
  const values=[...quotes.values()],capturedAt=values.map(q=>q.capturedAt).sort().at(-1);
  const snapshot={schema:"atlas.quote-snapshot.v1",source:"midas-atlas-visible-merged",capturedAt,receivedAt:capturedAt,
    sourceTimestamp:null,quotes:values};
  return {...evaluateSnapshotFreshness(snapshot,now,maxAgeMs),snapshot};
}
