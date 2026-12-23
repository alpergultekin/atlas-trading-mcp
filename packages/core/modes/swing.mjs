import { hold, normalizeDecision, usdQuotes, visibleSymbols } from "./contract.mjs";
import { atr, atrLevels, dailySeries, lastDailyPrice, sma, tightnessRatio } from "./daily-metrics.mjs";

export const swingMode = {
  id: "swing",
  label: "Swing",
  timeframe: "1d",
  active: true,
  comingSoon: false,
  decide({ bars = {}, dailyBars = {}, quotes, positions = [], policy, candidates = [] }) {
    if (positions.length) {
      return hold(`${positions[0].symbol} swing paper pozisyon açık · ATR stop ve hedef izleniyor`, positions[0].symbol);
    }

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const candidateMap = new Map((candidates || []).map(item => [item.symbol, item]));
    const ranked = [];

    for (const symbol of visibleSymbols(quotes, policy)) {
      const series = dailySeries(dailyBars, bars, symbol);
      const quote = quotesBySymbol.get(symbol);
      const price = lastDailyPrice(series, quote);
      if (series.length < 50 || !(price > 0)) continue;

      const closes = series.map(bar => bar.close);
      const sma20 = sma(closes, 20);
      const sma50 = sma(closes, 50);
      const aligned = Number.isFinite(sma20) && Number.isFinite(sma50) && price > sma20 && sma20 > sma50;
      const pullback = Number.isFinite(sma20) && price >= sma20 * 0.985 && price <= sma20 * 1.03;
      const tightness = tightnessRatio(series);
      const tight = Number.isFinite(tightness) && tightness <= 0.85;
      const screened = candidateMap.get(symbol);
      const score = Number.isFinite(screened?.score) ? screened.score : (aligned ? 62 : 40);
      if (!aligned || !(pullback || tight) || score < 55) continue;

      const levels = atrLevels(price, atr(series, 14), { stopMult: 1.5, targetMult: 3 });
      ranked.push({
        symbol,
        price,
        score: score + (pullback ? 4 : 0) + (tight ? 3 : 0),
        stop: levels.stop,
        target: levels.target,
        reason: pullback
          ? `Swing · SMA20/SMA50 hizalı geri çekilme · hazırlık ${score}`
          : `Swing · SMA20/SMA50 hizalı sıkışma · hazırlık ${score}`
      });
    }

    if (!ranked.length) return hold("Swing modu · trend, geri çekilme veya sıkışma kurulumu yok");
    ranked.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
    const selected = ranked[0];
    return [normalizeDecision({
      action: "buy",
      symbol: selected.symbol,
      stop: selected.stop,
      target: selected.target,
      reason: selected.reason
    })];
  }
};
