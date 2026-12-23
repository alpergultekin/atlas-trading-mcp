export const US_ETF_UNIVERSE = Object.freeze([
  "SPY", "QQQ", "IWM", "DIA", "SMH", "SOXX", "XLK", "XLF", "XLE", "XLV",
  "XLI", "XLY", "XLP", "XLU", "XLC", "XLB", "XLRE", "GLD", "TLT", "ARKK"
]);

export const US_EQUITY_UNIVERSE = Object.freeze([
  "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AVGO", "NFLX", "AMD",
  "ORCL", "CRM", "ADBE", "CSCO", "INTC", "QCOM", "TXN", "AMAT", "INTU", "NOW",
  "IBM", "ACN", "ADP", "PANW", "CRWD", "SNOW", "NET", "SHOP", "UBER", "ANET",
  "ARM", "SMCI", "MU", "LRCX", "KLAC", "ADI", "MRVL", "SNPS", "CDNS", "ASML",
  "JPM", "V", "MA", "BAC", "WFC", "GS", "MS", "BLK", "SCHW", "AXP", "C",
  "UNH", "JNJ", "LLY", "MRK", "ABBV", "TMO", "ABT", "DHR", "ISRG", "AMGN",
  "GILD", "PFE", "SYK", "VRTX",
  "XOM", "CVX", "COP", "SLB", "EOG",
  "GE", "CAT", "HON", "UNP", "UPS", "BA", "DE", "LMT", "RTX", "GEV",
  "WMT", "PG", "HD", "COST", "KO", "PEP", "MCD", "NKE", "SBUX", "LOW",
  "TGT", "DIS", "BKNG",
  "PLTR", "COIN", "APP", "HOOD", "MSTR", "RDDT", "VST", "CEG", "SOFI", "AFRM",
  "RBLX", "DKNG", "MARA", "IONQ", "RKLB"
]);

export const DAY_TRADE_UNIVERSE = Object.freeze([
  "SPY", "QQQ", "IWM", "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "AMD",
  "GOOGL", "NFLX", "PLTR", "COIN", "AVGO"
]);

export const HIGH_BETA_SYMBOLS = Object.freeze([
  "PLTR", "COIN", "APP", "HOOD", "MSTR", "SMCI", "ARM", "CRWD", "PANW", "SNOW",
  "NET", "SHOP", "UBER", "ANET", "VST", "CEG", "GEV", "RDDT", "TSLA", "AMD",
  "NVDA", "SOFI", "AFRM", "RBLX", "MARA"
]);

export const US_BROAD_UNIVERSE = Object.freeze([...new Set([...US_ETF_UNIVERSE, ...US_EQUITY_UNIVERSE])]);

const US_SYMBOL = /^[A-Z][A-Z0-9.-]{0,11}$/;

export function normalizeSymbol(value) {
  return String(value || "").trim().toUpperCase();
}

export function isUsSymbol(symbol, meta = {}) {
  const id = normalizeSymbol(symbol);
  if (!US_SYMBOL.test(id) || id.endsWith(".IS")) return false;
  if (meta?.market === "BIST" || meta?.currency === "TRY") return false;
  if (meta?.market && meta.market !== "US") return false;
  if (meta?.currency && meta.currency !== "USD") return false;
  return true;
}

export function uniqueUsSymbols(items = []) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    const symbol = typeof item === "string" ? normalizeSymbol(item) : normalizeSymbol(item?.symbol);
    const meta = typeof item === "string" ? {} : item || {};
    if (!isUsSymbol(symbol, meta) || seen.has(symbol)) continue;
    seen.add(symbol);
    out.push(symbol);
  }
  return out;
}

export function universeForMode(mode) {
  if (mode === "sector") return [...US_ETF_UNIVERSE];
  if (mode === "day") return [...DAY_TRADE_UNIVERSE];
  return [...US_EQUITY_UNIVERSE];
}

export function fallbackShortlistForMode(mode) {
  if (mode === "sector") return [...US_ETF_UNIVERSE].slice(0, 12);
  if (mode === "day") return [...DAY_TRADE_UNIVERSE].slice(0, 12);
  if (mode === "momentum") {
    return uniqueUsSymbols([...HIGH_BETA_SYMBOLS, "AAPL", "MSFT", "AMZN", "META", "AVGO", "NFLX"]).slice(0, 12);
  }
  if (mode === "aggressive_momentum") {
    return uniqueUsSymbols(["NVDA", "TSLA", "AMD", "PLTR", "COIN", "SMCI", "ARM", "MSTR", "HOOD", "APP", "META", "AVGO"]).slice(0, 12);
  }
  if (mode === "breakout") {
    return ["NVDA", "AVGO", "AMD", "ANET", "CRWD", "PANW", "META", "AMZN", "MSFT", "AAPL", "NOW", "ADBE"];
  }
  if (mode === "trend_following") {
    return ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "AVGO", "JPM", "LLY", "COST", "HD", "CAT"];
  }
  return ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "AVGO", "JPM", "UNH", "XOM", "COST", "HD"];
}
