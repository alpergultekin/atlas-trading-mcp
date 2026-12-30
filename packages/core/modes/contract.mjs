export const MODE_IDS = Object.freeze(["day", "swing", "momentum", "aggressive_momentum", "breakout", "sector", "trend_following", "monthly_strength", "trend_club"]);
export const ACTIVE_MODE_IDS = Object.freeze(["day", "swing", "momentum", "aggressive_momentum", "breakout", "sector", "trend_following", "monthly_strength", "trend_club"]);
export const COMING_SOON_MODE_IDS = Object.freeze([]);
export const PRIORITY_MODE_IDS = Object.freeze(["swing", "breakout", "sector", "day", "momentum"]);

export function assertStrategyMode(mode) {
  if (!mode || typeof mode !== "object") throw new Error("Strateji modu geçersiz");
  if (!MODE_IDS.includes(mode.id)) throw new Error("Bilinmeyen strateji modu");
  if (typeof mode.label !== "string" || !mode.label) throw new Error("Strateji modu etiketi gerekli");
  if (typeof mode.decide !== "function") throw new Error("Strateji modu decide sözleşmesini uygulamalı");
  return mode;
}

export function normalizeDecision(decision = {}) {
  const action = ["buy", "sell", "hold"].includes(decision.action) ? decision.action : "hold";
  return {
    action,
    symbol: typeof decision.symbol === "string" ? decision.symbol : null,
    stop: Number.isFinite(decision.stop) ? decision.stop : null,
    target: Number.isFinite(decision.target) ? decision.target : null,
    reason: String(decision.reason || (action === "hold" ? "Bekle" : "")).slice(0, 300)
  };
}

export function hold(reason, symbol = null) {
  return [normalizeDecision({ action: "hold", symbol, reason })];
}

export function sessionBars(bars, symbol, date) {
  const list = Array.isArray(bars?.[symbol]) ? bars[symbol] : Array.isArray(bars) ? bars.filter(bar => !bar.symbol || bar.symbol === symbol) : [];
  return date ? list.filter(bar => !bar.date || bar.date === date) : list;
}

export function extendedSessionBars(bars, symbol, clock) {
  const list = sessionBars(bars, symbol);
  if (!clock?.date) return list;
  const minute = clock.minute;
  return list.filter(bar => {
    if (!bar.date || bar.date === clock.date) {
      const barMinute = Number.isFinite(bar.minute) ? bar.minute : null;
      return barMinute == null || (barMinute >= 240 && barMinute < 1200) || minute == null;
    }
    if (minute != null && minute < 240) {
      const previous = new Date(`${clock.date}T12:00:00Z`);
      previous.setUTCDate(previous.getUTCDate() - 1);
      const prevDate = previous.toISOString().slice(0, 10);
      const barMinute = Number.isFinite(bar.minute) ? bar.minute : null;
      return bar.date === prevDate && (barMinute == null || barMinute >= 1200 || barMinute >= 960);
    }
    return false;
  });
}

export function quoteList(quotes) {
  if (Array.isArray(quotes?.snapshot?.quotes)) return quotes.snapshot.quotes;
  if (Array.isArray(quotes?.quotes)) return quotes.quotes;
  if (Array.isArray(quotes)) return quotes;
  return [];
}

export function usdQuotes(quotes) {
  return quoteList(quotes).filter(quote =>
    typeof quote?.symbol === "string" && Number.isFinite(quote.price) && quote.price > 0 &&
    (quote.currency == null || quote.currency === "USD")
  );
}

export function visibleSymbols(quotes, policy) {
  const symbols = usdQuotes(quotes).map(quote => quote.symbol);
  if (Array.isArray(policy?.allowedSymbols) && policy.allowedSymbols.length) {
    return symbols.filter(symbol => policy.allowedSymbols.includes(symbol));
  }
  return symbols;
}

export function barMinute(bar) {
  if (Number.isFinite(bar?.minute)) return bar.minute;
  const stamp = Date.parse(bar?.time || bar?.at || "");
  if (!Number.isFinite(stamp)) return null;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(stamp)).map(part => [part.type, part.value]));
  return Number(parts.hour) * 60 + Number(parts.minute);
}

export function openingRange(bars, openMinute = 570, rangeMinutes = 15) {
  const window = (bars || []).filter(bar => {
    const minute = barMinute(bar);
    return minute != null && minute >= openMinute && minute < openMinute + rangeMinutes;
  });
  if (window.length < 2) return null;
  return {
    high: Math.max(...window.map(bar => bar.high ?? bar.close ?? bar.price)),
    low: Math.min(...window.map(bar => bar.low ?? bar.close ?? bar.price)),
    samples: window.length
  };
}

export function lastPrice(bars, quote) {
  if (quote && Number.isFinite(quote.price)) return quote.price;
  const last = bars?.at?.(-1);
  return Number.isFinite(last?.close) ? last.close : Number.isFinite(last?.price) ? last.price : null;
}
