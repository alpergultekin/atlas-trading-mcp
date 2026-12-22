import { hold, lastPrice, normalizeDecision, sessionBars, usdQuotes, visibleSymbols } from "./contract.mjs";
import { recentMomentum } from "./samples.mjs";

export const momentumMode = {
  id: "momentum",
  label: "Momentum",
  timeframe: "5m",
  active: true,
  comingSoon: false,
  decide({ bars = {}, quotes, positions = [], policy, clock }) {
    const minute = clock?.minute;
    const date = clock?.date;
    const end = clock?.early ? 780 : 960;
    if (!clock || minute == null) return hold("Seans saati yok");
    if (minute < 570 || minute >= end) return hold("Momentum modu · normal seans dışında bekleniyor");

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const ranked = [];
    for (const symbol of visibleSymbols(quotes, policy)) {
      const symbolBars = sessionBars(bars, symbol, date);
      const quote = quotesBySymbol.get(symbol);
      const price = lastPrice(symbolBars, quote);
      const momentum = recentMomentum(symbolBars, quote?.capturedAt || symbolBars.at(-1)?.time);
      if (!(price > 0) || !momentum) continue;
      ranked.push({ symbol, price, momentum: momentum.percent });
    }
    ranked.sort((a, b) => b.momentum - a.momentum || a.symbol.localeCompare(b.symbol));

    if (positions.length) {
      const held = positions[0];
      const current = ranked.find(item => item.symbol === held.symbol);
      if (current && current.momentum <= -0.15) {
        return [normalizeDecision({
          action: "sell",
          symbol: held.symbol,
          reason: `Momentum zayıfladı (${current.momentum.toFixed(2)}%) · paper çıkış`
        })];
      }
      return hold(`${held.symbol} momentum paper pozisyon açık · sıralama izleniyor`, held.symbol);
    }

    const leader = ranked[0];
    if (!leader || leader.momentum < 0.15) {
      return hold(ranked.length ? "Momentum modu · lider sembol eşiğin altında" : "Momentum modu · yeterli fiyat örneği yok");
    }
    return [normalizeDecision({
      action: "buy",
      symbol: leader.symbol,
      stop: leader.price * (1 - (policy?.stopLossPercent || 3) / 100),
      target: leader.price * (1 + 2 * (policy?.stopLossPercent || 3) / 100),
      reason: `Kısa dönem momentum lideri · ${leader.momentum.toFixed(2)}%`
    })];
  }
};
