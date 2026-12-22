export const WATCHLIST_LIMIT = 250;
export const PERFORMANCE_PERIODS = [
  { id: "1D", label: "1G", title: "1 gün" },
  { id: "1W", label: "1H", title: "1 hafta" },
  { id: "1M", label: "1A", title: "1 ay" },
  { id: "3M", label: "3A", title: "3 ay" },
  { id: "1Y", label: "1Y", title: "1 yıl" }
];

const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,11}$/;
const ASSET_TYPES = new Set(["ETF", "STOCK", "OTHER"]);
const MARKETS = new Set(["US", "BIST"]);
const BUILT_IN_ETFS = new Set(["SOXL", "TQQQ", "QLD", "SSO", "FAS"]);

export const DEFAULT_WATCHLIST = ["SOXL", "TQQQ", "QLD", "SSO", "FAS"]
  .map(symbol => ({ symbol, assetType: "ETF", market: "US" }));

export function validateWatchlistEntry(symbolInput, assetTypeInput, marketInput) {
  const symbol = typeof symbolInput === "string" ? symbolInput.trim().toUpperCase() : "";
  const assetType = typeof assetTypeInput === "string" ? assetTypeInput.toUpperCase() : "";
  const market = typeof marketInput === "string" ? marketInput.toUpperCase() : "";
  if (!SYMBOL_PATTERN.test(symbol)) return { ok: false, error: "Sembol biçimi geçersiz." };
  if (!ASSET_TYPES.has(assetType)) return { ok: false, error: "Varlık türünü seç." };
  if (!MARKETS.has(market)) return { ok: false, error: "Piyasayı seç." };
  return { ok: true, entry: { symbol, assetType, market } };
}

export function normalizeWatchlist(value) {
  if (!Array.isArray(value)) return [...DEFAULT_WATCHLIST];
  const entries = [];
  const seen = new Set();
  for (const item of value.slice(0, WATCHLIST_LIMIT * 2)) {
    const legacySymbol = typeof item === "string";
    const result = validateWatchlistEntry(
      legacySymbol ? item : item?.symbol,
      legacySymbol ? (BUILT_IN_ETFS.has(String(item).toUpperCase()) ? "ETF" : "OTHER") : item?.assetType,
      legacySymbol ? "US" : item?.market
    );
    if (!result.ok) continue;
    const key = `${result.entry.market}:${result.entry.symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(result.entry);
    if (entries.length >= WATCHLIST_LIMIT) break;
  }
  return entries;
}

export function matchWatchlistQuote(entry, entries, quotes) {
  if (!entry || !Array.isArray(entries) || !Array.isArray(quotes)) return null;
  const sameSymbolQuotes = quotes.filter(quote => quote?.symbol === entry.symbol);
  const exact = sameSymbolQuotes.find(quote => quote.market === entry.market);
  if (exact) return { status: "matched", quote: exact };
  const unspecified = sameSymbolQuotes.filter(quote => quote.market == null);
  const sameSymbolEntries = entries.filter(item => item.symbol === entry.symbol);
  if (unspecified.length === 1 && sameSymbolEntries.length === 1) return { status: "matched", quote: unspecified[0] };
  if (unspecified.length) return { status: "ambiguous" };
  return null;
}

export function quotePeriodReturns(quote) {
  const supplied = quote?.returns && typeof quote.returns === "object" ? quote.returns : {};
  const daily = Number.isFinite(supplied["1D"]) ? supplied["1D"] : quote?.changeUnit === "percent" && Number.isFinite(quote.change) ? quote.change : quote?.changeUnit === "value" && Number.isFinite(quote.change) && Number.isFinite(quote.price) && quote.price - quote.change > 0 ? quote.change / (quote.price - quote.change) * 100 : null;
  return Object.fromEntries(PERFORMANCE_PERIODS.map(period => [period.id, Number.isFinite(supplied[period.id]) ? supplied[period.id] : period.id === "1D" ? daily : null]));
}

export function quoteFromPosition(entry, positions) {
  const position = Array.isArray(positions) ? positions.find(item => item?.symbol === entry?.symbol && (entry.market === "US" ? item.currency === "USD" : item.currency === "TRY")) : null;
  if (!position || !Number.isFinite(position.price) || position.price <= 0) return null;
  const change = Number.isFinite(position.dailyReturn) && Number.isFinite(position.quantity) && position.quantity > 0 ? position.dailyReturn / position.quantity : null;
  return { symbol: position.symbol, market: entry.market, price: position.price, currency: position.currency, change, changeUnit: change == null ? null : "value", returns: {} };
}


// Historical reference closes remain separate from the visible Atlas quote.
export function returnsFromAtlas(quote, history) {
  const result=quotePeriodReturns(quote);
  if(!Number.isFinite(quote?.price)||quote.price<=0)return result;
  for(const period of PERFORMANCE_PERIODS) {
    const base=history?.referencePrices?.[period.id];
    if(!Number.isFinite(result[period.id]) && Number.isFinite(base) && base>0)
      result[period.id]=(quote.price/base-1)*100;
  }
  return result;
}
