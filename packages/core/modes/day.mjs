import { hold, lastPrice, normalizeDecision, openingRange, sessionBars, usdQuotes, visibleSymbols } from "./contract.mjs";
import { recentMomentum, sessionMean } from "./samples.mjs";

function sessionEndMinute(clock) {
  return clock?.early ? 780 : 960;
}

export const dayMode = {
  id: "day",
  label: "Gün içi",
  timeframe: "5m",
  active: true,
  comingSoon: false,
  decide({ bars = {}, quotes, positions = [], policy, clock }) {
    const minute = clock?.minute;
    const date = clock?.date;
    const end = sessionEndMinute(clock);
    if (!clock || minute == null) return hold("Seans saati yok");
    if (minute < 570 || minute >= end) {
      if (positions.length) {
        return positions.map(position => normalizeDecision({
          action: "sell",
          symbol: position.symbol,
          reason: "Gün içi mod · seans sonu, açık paper pozisyon kapatılır"
        }));
      }
      return hold("Gün içi mod · normal seans dışında bekleniyor");
    }
    if (minute >= end - 5 && positions.length) {
      return positions.map(position => normalizeDecision({
        action: "sell",
        symbol: position.symbol,
        reason: "Gün içi mod · seans kapanışına yakın, pozisyon kapatılır"
      }));
    }
    if (positions.length) {
      return hold(`${positions[0].symbol} gün içi paper pozisyon açık · stop ve hedef izleniyor`, positions[0].symbol);
    }
    if (minute < 585) return hold("Gün içi mod · ilk 15 dk açılış aralığı toplanıyor");

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const candidates = [];
    for (const symbol of visibleSymbols(quotes, policy)) {
      const symbolBars = sessionBars(bars, symbol, date);
      const quote = quotesBySymbol.get(symbol);
      const price = lastPrice(symbolBars, quote);
      if (!(price > 0) || symbolBars.length < 4) continue;
      const range = openingRange(symbolBars);
      const mean = sessionMean(symbolBars);
      const momentum = recentMomentum(symbolBars, quote?.capturedAt || symbolBars.at(-1)?.time);
      const prev = symbolBars.at(-2);
      const prevPrice = prev ? (prev.close ?? prev.price) : null;

      if (range && range.high > range.low && price >= range.high * 1.001 && momentum?.percent >= 0.1) {
        const retest = symbolBars.slice(-4).some(bar => {
          const value = bar.close ?? bar.price;
          return value >= range.high * 0.998 && value <= range.high * 1.0025;
        });
        if (retest || price >= range.high * 1.001) {
          candidates.push({
            symbol,
            price,
            score: (momentum?.percent || 0) + (price / range.high - 1) * 100,
            stop: price * (1 - (policy?.stopLossPercent || 3) / 100),
            target: price * (1 + 2 * (policy?.stopLossPercent || 3) / 100),
            reason: "Gün içi ORB · açılış aralığı kırılımı"
          });
          continue;
        }
      }

      if (mean && prevPrice && prevPrice <= mean * 0.997 && price > prevPrice && price < mean) {
        candidates.push({
          symbol,
          price,
          score: (mean - price) / mean * 100,
          stop: Math.min(price, prevPrice) * (1 - (policy?.stopLossPercent || 3) / 100),
          target: mean,
          reason: "Gün içi VWAP vekili · seans ortalamasının altından dönüş"
        });
      }
    }

    if (!candidates.length) return hold("Gün içi mod · ORB veya ortalama dönüş sinyali yok");
    candidates.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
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
