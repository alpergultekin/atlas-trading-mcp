import { currencyFromText, parseLocaleNumber } from "./atlas-parser.mjs";

const HOST = "atlas.getmidas.com";
const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,11}$/;
const HEADER_ALIASES = {
  symbol: ["varlik", "sembol", "asset", "symbol", "ticker"],
  price: ["fiyat", "price", "son", "son fiyat", "last", "last price", "current price", "market price"],
  market: ["piyasa", "market", "borsa", "exchange"],
  currency: ["para birimi", "currency"],
  change: ["degisim", "gunluk degisim", "daily change", "day change", "change", "degisim yuzdesi", "daily change percent"]
};
const PERIOD_HEADER_ALIASES = {
  "1D": ["1d", "1g", "gunluk", "daily"],
  "1W": ["1w", "1h", "haftalik", "weekly"],
  "1M": ["1m", "1a", "aylik", "monthly"],
  "3M": ["3m", "3a", "3 aylik", "quarterly"],
  "1Y": ["1y", "yillik", "yearly", "annual"]
};
const FORBIDDEN_POSITION_HEADERS = ["adet", "miktar", "quantity", "shares", "pozisyon", "position", "market value", "ort maliyet", "average cost"];

function normalizeHeader(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/[^\p{L}\p{N}\s%]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function headerIndex(headers, field) {
  return headers.findIndex(header => {
    const normalized = normalizeHeader(header);
    return HEADER_ALIASES[field].some(alias => normalized === alias || normalized.startsWith(`${alias} `));
  });
}

function marketFromText(value) {
  const text = normalizeHeader(value);
  if (/\bbist\b|istanbul/.test(text)) return "BIST";
  if (/\b(us|abd|nasdaq|nyse|nysearca)\b/.test(text)) return "US";
  return null;
}

function validatePayload(payload) {
  if (!payload || payload.schema !== "atlas.visible-quotes.v1") throw new Error("Unsupported quote schema");
  if (payload.pageOrigin !== `https://${HOST}`) throw new Error("Untrusted Atlas origin");
  if (typeof payload.capturedAt !== "string" || !Number.isFinite(Date.parse(payload.capturedAt))) throw new Error("Invalid capture timestamp");
  if (!Array.isArray(payload.headers) || payload.headers.length < 2 || payload.headers.length > 24) throw new Error("Invalid quote header list");
  if (!Array.isArray(payload.rows) || payload.rows.length > 300) throw new Error("Invalid quote row list");
  if (payload.headers.some(cell => typeof cell !== "string" || cell.length > 128)) throw new Error("Invalid quote header");
  const cellCount = payload.rows.reduce((count, row) => count + (Array.isArray(row) ? row.length : 0), 0);
  if (cellCount > 300 * 24) throw new Error("Quote snapshot exceeds cell limit");
  for (const row of payload.rows) {
    if (!Array.isArray(row) || row.length > 24 || row.some(cell => typeof cell !== "string" || cell.length > 128)) throw new Error("Invalid quote cell");
  }
}

export function parseAtlasVisibleQuotes(payload) {
  validatePayload(payload);
  const normalizedHeaders = payload.headers.map(normalizeHeader);
  if (normalizedHeaders.some(header => FORBIDDEN_POSITION_HEADERS.some(alias => header === alias || header.startsWith(`${alias} `)))) {
    throw new Error("Portfolio columns are not valid in a quote table");
  }
  const indices = Object.fromEntries(Object.keys(HEADER_ALIASES).map(field => [field, headerIndex(payload.headers, field)]));
  const periodIndices = Object.fromEntries(Object.entries(PERIOD_HEADER_ALIASES).map(([period, aliases]) => [period, payload.headers.findIndex(header => {
    const normalized = normalizeHeader(header).replace(/^%\s*/, "");
    return normalized.includes("%") || aliases.some(alias => normalized === alias || normalized.startsWith(`${alias} `));
  })]));
  for (const required of ["symbol", "price"]) {
    if (indices[required] < 0) throw new Error(`Missing required quote column: ${required}`);
  }

  const changeHeader = indices.change >= 0 ? normalizeHeader(payload.headers[indices.change]) : "";
  const changeUnit = changeHeader.includes("%") || /percent|yuzde/.test(changeHeader) ? "percent" : "value";
  const quotes = [];
  const seen = new Set();
  for (const row of payload.rows) {
    const symbol = (row[indices.symbol] || "").trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol)) continue;
    const priceText = row[indices.price] || "";
    const price = parseLocaleNumber(priceText);
    if (price === null || price <= 0) continue;
    const market = indices.market >= 0 ? marketFromText(row[indices.market]) : null;
    const currencyCandidates = [
      currencyFromText(priceText),
      indices.currency >= 0 ? currencyFromText(row[indices.currency]) : null
    ].filter(Boolean);
    const currencies = new Set(currencyCandidates);
    const resolvedMarket = market || (currencies.size === 1 && currencies.has("USD") ? "US" : null);
    const key = `${resolvedMarket || "?"}:${symbol}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const returns = Object.fromEntries(Object.entries(periodIndices).map(([period, index]) => [period, index >= 0 ? parseLocaleNumber(row[index] || "") : null]));
    if (returns["1D"] === null && indices.change >= 0 && changeUnit === "percent") returns["1D"] = parseLocaleNumber(row[indices.change] || "");
    quotes.push({
      symbol,
      market: resolvedMarket,
      price,
      currency: currencies.size === 1 ? [...currencies][0] : null,
      change: indices.change >= 0 ? parseLocaleNumber(row[indices.change] || "") : null,
      changeUnit: indices.change >= 0 ? changeUnit : null,
      returns
    });
  }
  if (!quotes.length) throw new Error("No valid quotes found in visible watchlist table");
  return {
    schema: "atlas.quote-snapshot.v1",
    source: "midas-atlas-visible-quote-table",
    pageOrigin: `https://${HOST}`,
    capturedAt: new Date(Date.parse(payload.capturedAt)).toISOString(),
    receivedAt: new Date().toISOString(),
    sourceTimestamp: null,
    quotes,
    note: "Visible Atlas watchlist values only. capturedAt is the local DOM read time, not the market-data timestamp."
  };
}
