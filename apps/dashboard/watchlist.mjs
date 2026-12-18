export const WATCHLIST_LIMIT = 250;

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

