const day = 86400;
const cache = new Map();

export function summarizeHistory(series) {
  const adjusted = series.indicators?.adjclose?.[0]?.adjclose || [];
  const closes = series.indicators?.quote?.[0]?.close || [];
  const bars = (series.timestamp || []).flatMap((time, i) =>
    Number.isFinite(time) && adjusted[i] > 0 && Number.isFinite(adjusted[i]) && closes[i] > 0
      ? [{ time, adjusted: adjusted[i], close: closes[i] }] : []
  ).sort((a, b) => a.time - b.time);
  const latest = bars.at(-1);
  if (!latest) throw new Error("No daily history");
  const returns = {}, referencePrices = {};
  for (const [period, days] of Object.entries({ "1D": 1, "1W": 7, "1M": 30, "3M": 90, "1Y": 365 })) {
    const target = latest.time - days * day;
    const base = period === "1D" ? bars.at(-2) : bars.findLast(bar => bar.time <= target);
    const usable=base && base.time >= target - 7 * day;
    returns[period] = usable ? (latest.adjusted / base.adjusted - 1) * 100 : null;
    referencePrices[period] = usable ? base.adjusted * latest.close / latest.adjusted : null;
  }
  return { price: latest.close, currency: series.meta.currency, returns, referencePrices, asOf: new Date(latest.time * 1000).toISOString() };
}

export function loadHistory(symbol, market) {
  if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol || "") || !["US", "BIST"].includes(market)) return null;
  const ticker = market === "BIST" ? symbol + ".IS" : symbol.replaceAll(".", "-");
  const key = market + ":" + ticker;
  const existing = cache.get(key);
  if (existing?.expires > Date.now()) return existing.promise;
  if (cache.size >= 500) cache.delete(cache.keys().next().value);
  const entry = { expires: Date.now() + 300000 };
  entry.promise = (async () => {
    const response = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=2y&interval=1d&includeAdjustedClose=true`, {
      headers: {"User-Agent":"Mozilla/5.0"}, signal: AbortSignal.timeout(8000), redirect: "error"
    });
    if (!response.ok) throw new Error("History provider unavailable");
    const series = (await response.json()).chart?.result?.[0];
    if (series?.meta?.symbol !== ticker || series.meta.currency !== (market === "BIST" ? "TRY" : "USD")) throw new Error("Unexpected instrument");
    return summarizeHistory(series);
  })().catch(() => {
    entry.expires = Date.now() + 30000;
    return null;
  });
  cache.set(key, entry);
  return entry.promise;
}
