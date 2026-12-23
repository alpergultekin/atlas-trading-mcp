import { hold, normalizeDecision, usdQuotes, visibleSymbols } from "./contract.mjs";
import { atr, atrLevels, dailySeries, lastDailyPrice, rvol, sma, tightnessRatio } from "./daily-metrics.mjs";

export const breakoutMode = {
  id: "breakout",
  label: "Breakout",
  timeframe: "1d",
  active: true,
  comingSoon: false,
  decide({ bars = {}, dailyBars = {}, quotes, positions = [], policy, candidates = [] }) {
    if (positions.length) {
      return hold(`${positions[0].symbol} breakout paper pozisyon açık · stop ve hedef izleniyor`, positions[0].symbol);
    }

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const candidateMap = new Map((candidates || []).map(item => [item.symbol, item]));
    const ranked = [];

    for (const symbol of visibleSymbols(quotes, policy)) {
      const series = dailySeries(dailyBars, bars, symbol);
      const quote = quotesBySymbol.get(symbol);
      const price = lastDailyPrice(series, quote);
      if (series.length < 50 || !(price > 0)) continue;

      const tightness = tightnessRatio(series);
      const volumeRatio = rvol(series);
      const high20 = Math.max(...series.slice(-20).map(bar => bar.high));
      const high50 = Math.max(...series.slice(-50).map(bar => bar.high));
      const pivot = Math.max(high20, high50);
      const distancePct = (pivot - price) / price * 100;
      const nearHigh = distancePct <= 2;
      const tight = Number.isFinite(tightness) && tightness <= 0.8;
      const volumeOk = volumeRatio == null || volumeRatio >= 1.2;
      const closes = series.map(bar => bar.close);
      const sma20 = sma(closes, 20);
      const sma50 = sma(closes, 50);
      const aligned = Number.isFinite(sma20) && Number.isFinite(sma50) && price > sma50 && sma20 >= sma50 * 0.995;
      const screened = candidateMap.get(symbol);
      const score = Number.isFinite(screened?.score) ? screened.score : 50;
      if (!tight || !nearHigh || !volumeOk || !aligned) continue;

      const consolidationLow = Math.min(...series.slice(-10).map(bar => bar.low));
      const levels = atrLevels(price, atr(series, 14), { stopMult: 1.2, targetMult: 2.8 });
      const stop = Math.min(levels.stop, consolidationLow * 0.995);
      ranked.push({
        symbol,
        price,
        score: score + (volumeRatio || 1) * 4 + Math.max(0, 2 - distancePct),
        stop,
        target: levels.target,
        reason: `Breakout · sıkışma kırılımı · RVOL ${volumeRatio == null ? "yok" : volumeRatio.toFixed(2)} · zirveye %${distancePct.toFixed(2)}`
      });
    }

    if (!ranked.length) return hold("Breakout modu · sıkışma, RVOL ve 20/50 gün zirve teyidi bekleniyor");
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
