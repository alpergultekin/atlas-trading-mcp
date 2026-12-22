import { hold, lastPrice, normalizeDecision, openingRange, sessionBars, usdQuotes, visibleSymbols } from "./contract.mjs";
import { recentMomentum } from "./samples.mjs";

export const breakoutMode = {
  id: "breakout",
  label: "Kırılım",
  timeframe: "5m",
  active: true,
  comingSoon: false,
  decide({ bars = {}, quotes, positions = [], policy, clock }) {
    const minute = clock?.minute;
    const date = clock?.date;
    const end = clock?.early ? 780 : 960;
    if (!clock || minute == null) return hold("Seans saati yok");
    if (minute < 570 || minute >= end) return hold("Kırılım modu · normal seans dışında bekleniyor");
    if (positions.length) {
      return hold(`${positions[0].symbol} kırılım paper pozisyon açık · stop ve hedef izleniyor`, positions[0].symbol);
    }
    if (minute < 585) return hold("Kırılım modu · açılış aralığı bekleniyor");

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const candidates = [];
    for (const symbol of visibleSymbols(quotes, policy)) {
      const symbolBars = sessionBars(bars, symbol, date);
      const quote = quotesBySymbol.get(symbol);
      const price = lastPrice(symbolBars, quote);
      const range = openingRange(symbolBars);
      if (!(price > 0) || !range || !(range.high > range.low) || symbolBars.length < 4) continue;

      let breakoutAt = null;
      let retested = false;
      for (const bar of symbolBars) {
        const value = bar.close ?? bar.price;
        const stamp = bar.time;
        if (value < range.high * 0.9975) {
          breakoutAt = null;
          retested = false;
        } else if (breakoutAt && !retested && Date.parse(stamp) > Date.parse(breakoutAt) && value >= range.high * 0.998 && value <= range.high * 1.0025) {
          retested = true;
        } else if (!breakoutAt && value >= range.high * 1.001) {
          breakoutAt = stamp;
        }
      }
      const momentum = recentMomentum(symbolBars, quote?.capturedAt || symbolBars.at(-1)?.time);
      if (retested && price >= range.high * 1.001) {
        candidates.push({
          symbol,
          price,
          breakout: price / range.high - 1,
          momentum: momentum?.percent ?? 0,
          stop: price * (1 - (policy?.stopLossPercent || 3) / 100),
          target: price * (1 + 2 * (policy?.stopLossPercent || 3) / 100),
          reason: "Açılış aralığı kırılımı ve geri test"
        });
      }
    }

    if (!candidates.length) return hold("Kırılım modu · kırılım + geri test sinyali bekleniyor");
    candidates.sort((a, b) => b.momentum - a.momentum || b.breakout - a.breakout || a.symbol.localeCompare(b.symbol));
    const selected = candidates[0];
    return [normalizeDecision({
      action: "buy",
      symbol: selected.symbol,
      stop: selected.stop,
      target: selected.target,
      reason: selected.reason
    })];
  }
};
