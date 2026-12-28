import { marketClock } from "./research-schedule.mjs";
import { US_BROAD_UNIVERSE, US_EQUITY_UNIVERSE } from "./us-universe.mjs";

const day = 86400;
const cache = new Map();
const barCache = new Map();
const hourlyCache = new Map();
const intradayCache = new Map();

export const YAHOO_EXTENDED_MAX_AGE_MS = 12 * 60_000;
export const LIQUID_US_SYMBOLS = US_EQUITY_UNIVERSE;
export const DEFAULT_SCAN_UNIVERSE = US_BROAD_UNIVERSE;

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
  // Up to 16 characters: Yahoo's numbered coin tickers are long (PEPE24478-USD).
  if (!/^[A-Z][A-Z0-9.-]{0,15}$/.test(symbol || "") || !["US", "BIST"].includes(market)) return null;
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

function cachedPromise(store, key, loader, ttlMs = 300000) {
  const existing = store.get(key);
  if (existing?.expires > Date.now()) return existing.promise;
  if (store.size >= 500) store.delete(store.keys().next().value);
  const entry = { expires: Date.now() + ttlMs };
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

export function parseIntradayBars(series) {
  const quote = series?.indicators?.quote?.[0] || {};
  return (series?.timestamp || []).flatMap((time, i) => {
    const close = quote.close?.[i];
    const high = quote.high?.[i];
    const low = quote.low?.[i];
    const open = quote.open?.[i];
    const volume = quote.volume?.[i];
    if (!Number.isFinite(time) || !Number.isFinite(close) || close <= 0) return [];
    if (!Number.isFinite(high) || !Number.isFinite(low) || low <= 0 || high < low) return [];
    const stamp = time * 1000;
    const clock = marketClock(new Date(stamp));
    return [{
      time: stamp,
      date: clock.date,
      minute: clock.minute,
      open: Number.isFinite(open) && open > 0 ? open : close,
      high,
      low,
      close,
      volume: Number.isFinite(volume) && volume >= 0 ? volume : 0
    }];
  }).sort((a, b) => a.time - b.time);
}

export function quoteFromIntraday(series, bars, now = Date.now()) {
  const last = Array.isArray(bars) ? bars.at(-1) : null;
  const metaPrice = Number(series?.meta?.fulldayPrice);
  const regularPrice = Number(series?.meta?.regularMarketPrice);
  const price = last?.close > 0 ? last.close : (metaPrice > 0 ? metaPrice : regularPrice);
  const lastTime = Number.isFinite(last?.time) ? last.time : (Number.isFinite(series?.meta?.regularMarketTime) ? series.meta.regularMarketTime * 1000 : null);
  if (!(price > 0) || !Number.isFinite(lastTime)) return null;
  const ageMs = Math.max(0, now - lastTime);
  return {
    price,
    capturedAt: new Date(lastTime).toISOString(),
    ageMs,
    stale: ageMs > YAHOO_EXTENDED_MAX_AGE_MS,
    currency: series?.meta?.currency || "USD"
  };
}

async function fetchExtendedChartSeries(ticker, market) {
  const response = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=5d&includePrePost=true`, {
    headers: {"User-Agent":"Mozilla/5.0"}, signal: AbortSignal.timeout(8000), redirect: "error"
  });
  if (!response.ok) throw new Error("Intraday provider unavailable");
  const series = (await response.json()).chart?.result?.[0];
  if (series?.meta?.symbol !== ticker || series.meta.currency !== (market === "BIST" ? "TRY" : "USD")) throw new Error("Unexpected instrument");
  return series;
}

async function fetchHourlyChartSeries(ticker, market) {
  const response = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1h&range=5d&includePrePost=true`, {
    headers: {"User-Agent":"Mozilla/5.0"}, signal: AbortSignal.timeout(8000), redirect: "error"
  });
  if (!response.ok) throw new Error("Hourly provider unavailable");
  const series = (await response.json()).chart?.result?.[0];
  if (series?.meta?.symbol !== ticker || series.meta.currency !== (market === "BIST" ? "TRY" : "USD")) throw new Error("Unexpected instrument");
  return series;
}

export function loadHourlyBars(symbol, market = "US") {
  const ticker = tickerFor(symbol, market);
  if (!ticker) return Promise.resolve(null);
  return cachedPromise(hourlyCache, market + ":" + ticker, async () => {
    const bars = parseIntradayBars(await fetchHourlyChartSeries(ticker, market));
    return bars.length ? bars : null;
  }, 12 * 60_000);
}

export function loadExtendedHoursBars(symbol, market = "US") {
  const ticker = tickerFor(symbol, market);
  if (!ticker) return Promise.resolve(null);
  return cachedPromise(intradayCache, market + ":" + ticker, async () => {
    const series = await fetchExtendedChartSeries(ticker, market);
    const bars = parseIntradayBars(series);
    if (!bars.length) return null;
    return { bars, quote: quoteFromIntraday(series, bars), seriesMeta: { symbol: series.meta.symbol, currency: series.meta.currency } };
  }, 20_000);
}

export function resolveScanUniverse(policy) {
  if (Array.isArray(policy?.allowedSymbols) && policy.allowedSymbols.length) {
    return [...new Set(policy.allowedSymbols.map(symbol => String(symbol || "").toUpperCase()).filter(Boolean))];
  }
  return [...DEFAULT_SCAN_UNIVERSE];
}

export async function mapPool(items, limit, mapper) {
  const out = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = index;
      index += 1;
      out[current] = await mapper(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

export async function loadExtendedHoursMarket(symbols, { now = Date.now(), loadIntraday = loadExtendedHoursBars } = {}) {
  const unique = [...new Set((symbols || []).filter(Boolean))].slice(0, 24);
  const rows = await mapPool(unique, 6, async symbol => {
    try {
      const pending = Promise.resolve(loadIntraday(symbol, "US"));
      const timeout = new Promise(resolve => setTimeout(() => resolve(null), 2500));
      const loaded = await Promise.race([pending, timeout]);
      if (!loaded) return null;
      const bars = Array.isArray(loaded) ? loaded : loaded.bars;
      const quote = loaded.quote || quoteFromIntraday(null, bars, now);
      if (!Array.isArray(bars) || !bars.length || !(quote?.price > 0)) return null;
      return { symbol, bars, quote: { ...quote, ageMs: Math.max(0, now - Date.parse(quote.capturedAt || bars.at(-1).time)) } };
    } catch {
      return null;
    }
  });
  const usable = rows.filter(Boolean);
  if (!usable.length) {
    return { connected: false, stale: true, ageMs: null, dataSource: "none", quotes: [], bars: {}, capturedAt: null };
  }
  const newest = usable.reduce((best, row) => Math.max(best, Date.parse(row.quote.capturedAt) || 0), 0);
  const ageMs = newest ? Math.max(0, now - newest) : null;
  const stale = !Number.isFinite(ageMs) || ageMs > YAHOO_EXTENDED_MAX_AGE_MS;
  const capturedAt = newest ? new Date(newest).toISOString() : new Date(now).toISOString();
  const quotes = usable.map(row => ({
    symbol: row.symbol,
    price: row.quote.price,
    currency: "USD",
    market: "US",
    capturedAt: row.quote.capturedAt,
    source: "yahoo-extended"
  }));
  const bars = Object.fromEntries(usable.map(row => [row.symbol, row.bars.map(bar => ({
    ...bar,
    symbol: row.symbol,
    time: typeof bar.time === "number" ? new Date(bar.time).toISOString() : bar.time
  }))]));
  return {
    connected: true,
    stale,
    ageMs,
    dataSource: "yahoo-extended",
    maxAgeMs: YAHOO_EXTENDED_MAX_AGE_MS,
    quotes,
    bars,
    capturedAt,
    snapshot: {
      schema: "atlas.quote-snapshot.v1",
      source: "yahoo-extended-hours",
      capturedAt,
      receivedAt: capturedAt,
      sourceTimestamp: capturedAt,
      quotes
    }
  };
}
