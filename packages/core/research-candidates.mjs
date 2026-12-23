import { loadDailyBars } from "./market-history.mjs";
import { barsFromQuoteSamples, screenCandidates } from "./stock-screener.mjs";
import { loadRiskPolicy, SYMBOL_PATTERN } from "./risk-policy.mjs";
import { readResearchFile, writeResearchFile } from "./research-schedule.mjs";

export const CANDIDATES_FILE = "research-candidates.json";
const DEFAULT_SYMBOLS = ["SOXL", "TQQQ", "QLD", "SSO", "FAS"];
const BENCHMARKS = ["SPY", "QQQ"];

function uniqueSymbols(values) {
  const symbols = [];
  for (const item of values) {
    const symbol = String(item || "").trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol) || symbols.includes(symbol)) continue;
    symbols.push(symbol);
  }
  return symbols.slice(0, 40);
}

function quoteList(quotes) {
  return Array.isArray(quotes?.snapshot?.quotes) ? quotes.snapshot.quotes
    : Array.isArray(quotes?.quotes) ? quotes.quotes
    : Array.isArray(quotes) ? quotes : [];
}

async function localHistory(reader) {
  const saved = await reader("daily-history.json", null);
  return saved && typeof saved === "object" ? saved : {};
}

function barsFromLocal(entry) {
  if (Array.isArray(entry)) return entry;
  if (Array.isArray(entry?.bars)) return entry.bars;
  return null;
}

export async function loadSymbolBars(symbol, market, { reader = readResearchFile, loadBars = loadDailyBars } = {}) {
  const local = barsFromLocal((await localHistory(reader))[symbol]);
  if (local?.length) return local;
  try {
    const remote = await loadBars(symbol, market);
    return Array.isArray(remote) ? remote : [];
  } catch {
    return [];
  }
}

export async function buildCandidateReport({
  quotes = null,
  extraSymbols = [],
  reader = readResearchFile,
  writer = writeResearchFile,
  loadBars = loadDailyBars,
  persist = true
} = {}) {
  const policy = await loadRiskPolicy(reader);
  const visible = quoteList(quotes);
  const markets = {};
  for (const quote of visible) {
    if (quote?.symbol) markets[quote.symbol] = quote.market === "BIST" ? "BIST" : "US";
  }
  const symbols = uniqueSymbols([
    ...extraSymbols,
    ...(policy.allowedSymbols || []),
    ...visible.map(item => item.symbol),
    ...DEFAULT_SYMBOLS
  ]);
  const histories = {};
  const needed = uniqueSymbols([...BENCHMARKS, ...symbols]);
  await Promise.all(needed.map(async symbol => {
    const market = markets[symbol] || "US";
    histories[symbol] = await loadSymbolBars(symbol, market, { reader, loadBars });
  }));

  const state = await reader("bot-state.json", {});
  const samples = state?.samples && typeof state.samples === "object" ? state.samples : {};
  for (const symbol of symbols) {
    if ((histories[symbol] || []).length >= 20) continue;
    const fallback = barsFromQuoteSamples(samples[symbol] || []);
    if (fallback.length) histories[symbol] = fallback;
  }

  const dataFresh = Boolean(quotes?.connected) && quotes?.stale !== true;
  const report = screenCandidates({
    symbols,
    histories,
    quotes: visible,
    dataFresh,
    markets
  });
  if (persist) await writer(CANDIDATES_FILE, { schema: "atlas.research-candidates.v1", ...report });
  return report;
}

export async function readCandidateReport(reader = readResearchFile) {
  return reader(CANDIDATES_FILE, null);
}
