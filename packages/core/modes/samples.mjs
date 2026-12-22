import { marketClock } from "../research-schedule.mjs";

export function quotesToSampleBars(samplesBySymbol = {}) {
  const bars = {};
  for (const [symbol, samples] of Object.entries(samplesBySymbol || {})) {
    bars[symbol] = (samples || []).map(sample => {
      const clock = marketClock(new Date(sample.at));
      return {
        symbol,
        date: clock.date,
        minute: clock.minute,
        time: sample.at,
        open: sample.price,
        high: sample.price,
        low: sample.price,
        close: sample.price,
        price: sample.price,
        volume: 0
      };
    });
  }
  return bars;
}

export function mergeBars(primary = {}, fallback = {}) {
  const symbols = new Set([...Object.keys(primary || {}), ...Object.keys(fallback || {})]);
  const merged = {};
  for (const symbol of symbols) {
    merged[symbol] = (primary[symbol] && primary[symbol].length ? primary[symbol] : fallback[symbol]) || [];
  }
  return merged;
}

export function recentMomentum(bars, at, minAgeMs = 120_000, maxAgeMs = 300_000) {
  if (!Array.isArray(bars) || bars.length < 2) return null;
  const time = Date.parse(at || bars.at(-1).time);
  const last = bars.at(-1);
  const lastPrice = last.close ?? last.price;
  const reference = [...bars].reverse().find(bar => {
    const age = time - Date.parse(bar.time);
    return age >= minAgeMs && age <= maxAgeMs;
  });
  if (!reference || !(lastPrice > 0)) return null;
  const refPrice = reference.close ?? reference.price;
  if (!(refPrice > 0)) return null;
  return { percent: (lastPrice / refPrice - 1) * 100, referenceAt: reference.time };
}

export function sessionMean(bars) {
  if (!bars?.length) return null;
  const values = bars.map(bar => bar.close ?? bar.price).filter(value => Number.isFinite(value) && value > 0);
  if (!values.length) return null;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
