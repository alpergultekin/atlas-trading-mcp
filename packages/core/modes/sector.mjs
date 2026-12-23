import { hold, normalizeDecision, usdQuotes, visibleSymbols } from "./contract.mjs";
import { atr, atrLevels, dailySeries, lastDailyPrice, periodReturn, sma } from "./daily-metrics.mjs";

export const INDEX_ETF_SYMBOLS = Object.freeze(["SPY", "QQQ", "IWM", "XLK", "XLF", "XLE", "XLV", "SMH", "DIA"]);
const DEFENSIVE = new Set(["XLV", "XLP", "XLU", "TLT", "GLD"]);

export function isIndexEtfSymbol(symbol, quote) {
  const id = String(symbol || "").toUpperCase();
  if (INDEX_ETF_SYMBOLS.includes(id)) return true;
  const type = String(quote?.assetType || quote?.type || "").toUpperCase();
  return type === "ETF" || type === "INDEX";
}

export const sectorMode = {
  id: "sector",
  label: "Endeks / ETF",
  timeframe: "1d",
  active: true,
  comingSoon: false,
  decide({ bars = {}, dailyBars = {}, quotes, positions = [], policy, regime = "neutral" }) {
    if (positions.length) {
      return hold(`${positions[0].symbol} endeks/ETF paper pozisyon açık · rotasyon izleniyor`, positions[0].symbol);
    }

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const visible = visibleSymbols(quotes, policy);
    const universe = [...new Set([
      ...INDEX_ETF_SYMBOLS.filter(symbol => visible.includes(symbol)),
      ...visible.filter(symbol => isIndexEtfSymbol(symbol, quotesBySymbol.get(symbol)))
    ])];

    const benchmark = dailySeries(dailyBars, bars, "SPY");
    const benchRet = periodReturn(benchmark, 20) ?? 0;
    const ranked = [];

    for (const symbol of universe) {
      const series = dailySeries(dailyBars, bars, symbol);
      const quote = quotesBySymbol.get(symbol);
      const price = lastDailyPrice(series, quote) || quote?.price;
      if (series.length < 50 || !(price > 0)) continue;
      const closes = series.map(bar => bar.close);
      const sma50 = sma(closes, 50);
      const ret20 = periodReturn(series, 20);
      if (!Number.isFinite(ret20) || !Number.isFinite(sma50)) continue;
      const relative = ret20 - benchRet;
      if (regime === "risk_off" && !DEFENSIVE.has(symbol) && relative < 1) continue;
      if (regime !== "risk_off" && price < sma50) continue;
      ranked.push({
        symbol,
        price,
        relative,
        ret20,
        score: relative + (price > sma50 ? 2 : 0) + (DEFENSIVE.has(symbol) && regime === "risk_off" ? 3 : 0)
      });
    }

    if (!ranked.length) return hold("Endeks / ETF modu · likit endeks veya ETF göreli güç adayı yok");
    ranked.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
    const selected = ranked[0];
    if (selected.relative < 0 && regime !== "risk_off") {
      return hold("Endeks / ETF modu · lider göreli güç henüz endeksin önünde değil");
    }
    const series = dailySeries(dailyBars, bars, selected.symbol);
    const levels = atrLevels(selected.price, atr(series, 14), { stopMult: 1.6, targetMult: 2.6 });
    const regimeNote = regime === "risk_off" ? "risk-off savunmacı seçim" : regime === "risk_on" ? "risk-on rotasyon" : "nötr rotasyon";
    return [normalizeDecision({
      action: "buy",
      symbol: selected.symbol,
      stop: levels.stop,
      target: levels.target,
      reason: `Endeks / ETF · ${regimeNote} · ${selected.symbol} göreli güç ${selected.relative.toFixed(2)}`
    })];
  }
};
