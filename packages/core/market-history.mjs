const day = 86400;
const cache = new Map();
const barCache = new Map();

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

export function parseDailyBars(series) {
  const quote = series?.indicators?.quote?.[0] || {};
  const adjusted = series?.indicators?.adjclose?.[0]?.adjclose || [];
  return (series?.timestamp || []).flatMap((time, i) => {
    const close = quote.close?.[i];
    const high = quote.high?.[i];
    const low = quote.low?.[i];
    const open = quote.open?.[i];
    const volume = quote.volume?.[i];
    if (!Number.isFinite(time) || !Number.isFinite(close) || close <= 0) return [];
    if (!Number.isFinite(high) || !Number.isFinite(low) || low <= 0 || high < low) return [];
    return [{
      time: time * 1000,
      open: Number.isFinite(open) && open > 0 ? open : close,
      high,
      low,
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : null,
      adjusted: Number.isFinite(adjusted[i]) && adjusted[i] > 0 ? adjusted[i] : close
    }];
  }).sort((a, b) => a.time - b.time);
}

function tickerFor(symbol, market) {
  if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol || "") || !["US", "BIST"].includes(market)) return null;
  return market === "BIST" ? symbol + ".IS" : symbol.replaceAll(".", "-");
}

async function fetchChartSeries(ticker, market) {
  const response = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?range=2y&interval=1d&includeAdjustedClose=true`, {
    headers: {"User-Agent":"Mozilla/5.0"}, signal: AbortSignal.timeout(8000), redirect: "error"
  });
  if (!response.ok) throw new Error("History provider unavailable");
  const series = (await response.json()).chart?.result?.[0];
  if (series?.meta?.symbol !== ticker || series.meta.currency !== (market === "BIST" ? "TRY" : "USD")) throw new Error("Unexpected instrument");
  return series;
}

function cachedPromise(store, key, loader) {
  const existing = store.get(key);
  if (existing?.expires > Date.now()) return existing.promise;
  if (store.size >= 500) store.delete(store.keys().next().value);
  const entry = { expires: Date.now() + 300000 };
  entry.promise = loader().catch(() => {
    entry.expires = Date.now() + 30000;
    return null;
  });
  store.set(key, entry);
  return entry.promise;
}

export function loadHistory(symbol, market) {
  const ticker = tickerFor(symbol, market);
  if (!ticker) return null;
  return cachedPromise(cache, market + ":" + ticker, async () => summarizeHistory(await fetchChartSeries(ticker, market)));
}

export function loadDailyBars(symbol, market = "US") {
  const ticker = tickerFor(symbol, market);
  if (!ticker) return Promise.resolve(null);
  return cachedPromise(barCache, market + ":" + ticker, async () => {
    const bars = parseDailyBars(await fetchChartSeries(ticker, market));
    return bars.length ? bars : null;
  });
}
