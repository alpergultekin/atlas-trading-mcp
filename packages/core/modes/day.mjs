import { extendedSessionBars, hold, lastPrice, normalizeDecision, openingRange, sessionBars, usdQuotes, visibleSymbols } from "./contract.mjs";
import { recentMomentum, sessionMean } from "./samples.mjs";
import { isExtendedHoursEnabled } from "../risk-policy.mjs";

function sessionEndMinute(clock) {
  return clock?.early ? 780 : 960;
}

function extendedSessionEndMinute(clock) {
  return clock?.early ? 1020 : 1200;
}

export const dayMode = {
  id: "day",
  label: "Gün İçi",
  timeframe: "5m",
  active: true,
  comingSoon: false,
  decide({ bars = {}, quotes, positions = [], policy, clock }) {
    const minute = clock?.minute;
    const date = clock?.date;
    const extended = isExtendedHoursEnabled(policy) && clock?.extendedHoursEnabled !== false;
    const phase = clock?.phase || (minute == null ? "closed" : (minute < 570 || minute >= sessionEndMinute(clock) ? "closed" : "regular"));
    const regularEnd = sessionEndMinute(clock);
    const extendedEnd = extendedSessionEndMinute(clock);
    if (!clock || minute == null) return hold("Seans saati yok");
    if (!extended && (minute < 570 || minute >= regularEnd)) {
      if (positions.length) {
        return positions.map(position => normalizeDecision({
          action: "sell",
          symbol: position.symbol,
          reason: "Gün içi mod · seans sonu, açık paper pozisyon kapatılır"
        }));
      }
      return hold("Gün içi mod · normal seans dışında bekleniyor");
    }
    if (extended && (phase === "closed" || clock.tradable === false)) {
      if (positions.length) {
        return positions.map(position => normalizeDecision({
          action: "sell",
          symbol: position.symbol,
          reason: "Gün içi mod · hafta sonu veya tatil, açık paper pozisyon kapatılır"
        }));
      }
      return hold("Gün içi mod · piyasa kapalı, bekleniyor");
    }
    if (!extended && minute >= regularEnd - 5 && positions.length) {
      return positions.map(position => normalizeDecision({
        action: "sell",
        symbol: position.symbol,
        reason: "Gün içi mod · seans kapanışına yakın, pozisyon kapatılır"
      }));
    }
    if (extended && phase === "after_hours" && minute >= extendedEnd - 5 && positions.length && clock?.weekday === "Fri") {
      return positions.map(position => normalizeDecision({
        action: "sell",
        symbol: position.symbol,
        reason: "Gün içi mod · haftalık uzatılmış seans kapanışına yakın, pozisyon kapatılır"
      }));
    }
    if (positions.length) {
      return hold(`${positions[0].symbol} gün içi paper pozisyon açık · stop ve hedef izleniyor`, positions[0].symbol);
    }
    if (!extended && minute < 585) return hold("Gün içi mod · ilk 15 dk açılış aralığı toplanıyor");
    if (extended && phase === "regular" && minute < 585) return hold("Gün içi mod · ilk 15 dk açılış aralığı toplanıyor");

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const candidates = [];
    for (const symbol of visibleSymbols(quotes, policy)) {
      const symbolBars = extended ? extendedSessionBars(bars, symbol, clock) : sessionBars(bars, symbol, date);
      const quote = quotesBySymbol.get(symbol);
      const price = lastPrice(symbolBars, quote);
      if (!(price > 0) || symbolBars.length < 4) continue;
      const range = openingRange(symbolBars);
      const mean = sessionMean(symbolBars);
      const momentum = recentMomentum(symbolBars, quote?.capturedAt || symbolBars.at(-1)?.time);
      const prev = symbolBars.at(-2);
      const prevPrice = prev ? (prev.close ?? prev.price) : null;

      if ((!extended || phase === "regular") && range && range.high > range.low && price >= range.high * 1.001 && momentum?.percent >= 0.1) {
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

      if (extended && phase !== "regular" && momentum?.percent >= 0.15) {
        candidates.push({
          symbol,
          price,
          score: momentum.percent,
          stop: price * (1 - (policy?.stopLossPercent || 3) / 100),
          target: price * (1 + 2 * (policy?.stopLossPercent || 3) / 100),
          reason: `Gün içi uzatılmış saat · kısa dönem momentum ${momentum.percent.toFixed(2)}%`
        });
        continue;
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
