const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

export function validDailyBars(bars) {
  return (Array.isArray(bars) ? bars : []).filter(bar =>
    Number.isFinite(bar?.close) && bar.close > 0 &&
    Number.isFinite(bar?.high) && Number.isFinite(bar?.low) && bar.low > 0 && bar.high >= bar.low
  );
}

export function dailySeries(dailyBars, bars, symbol) {
  const preferred = validDailyBars(dailyBars?.[symbol]);
  if (preferred.length) return preferred;
  return validDailyBars(Array.isArray(bars?.[symbol]) ? bars[symbol] : []);
}

export function sma(closes, length) {
  if (!Array.isArray(closes) || closes.length < length) return null;
  return mean(closes.slice(-length));
}

export function ema(closes, length) {
  if (!Array.isArray(closes) || closes.length < length) return null;
  const seed = mean(closes.slice(0, length));
  if (!Number.isFinite(seed)) return null;
  const multiplier = 2 / (length + 1);
  let value = seed;
  for (let i = length; i < closes.length; i += 1) {
    value = closes[i] * multiplier + value * (1 - multiplier);
  }
  return value;
}

export function donchianHigh(bars, length = 20) {
  const series = validDailyBars(bars);
  if (series.length < length) return null;
  return Math.max(...series.slice(-length).map(bar => bar.high));
}

export function donchianLow(bars, length = 20) {
  const series = validDailyBars(bars);
  if (series.length < length) return null;
  return Math.min(...series.slice(-length).map(bar => bar.low));
}

export function atr(bars, length = 14) {
  const series = validDailyBars(bars);
  if (series.length <= length) return null;
  const ranges = [];
  for (let i = 1; i < series.length; i += 1) {
    const bar = series[i];
    const prev = series[i - 1].close;
    ranges.push(Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev)));
  }
  if (ranges.length < length) return null;
  return mean(ranges.slice(-length));
}

export function rvol(bars) {
  const volumes = validDailyBars(bars).map(bar => bar.volume).filter(value => Number.isFinite(value) && value >= 0);
  if (volumes.length < 21) return null;
  const last = volumes.at(-1);
  const avg = mean(volumes.slice(-21, -1));
  if (!(avg > 0)) return null;
  return last / avg;
}

export function periodReturn(bars, days) {
  const series = validDailyBars(bars);
  if (series.length <= days) return null;
  const latest = series.at(-1).close;
  const base = series.at(-1 - days).close;
  return base > 0 ? (latest / base - 1) * 100 : null;
}

export function tightnessRatio(bars) {
  const series = validDailyBars(bars);
  if (series.length < 30) return null;
  const recent = series.slice(-10);
  const prior = series.slice(-30, -10);
  const recentRange = Math.max(...recent.map(bar => bar.high)) - Math.min(...recent.map(bar => bar.low));
  const priorRange = Math.max(...prior.map(bar => bar.high)) - Math.min(...prior.map(bar => bar.low));
  if (!(recentRange > 0) || !(priorRange > 0)) return null;
  return recentRange / priorRange;
}

export function lastDailyPrice(bars, quote) {
  if (Number.isFinite(quote?.price) && quote.price > 0) return quote.price;
  return validDailyBars(bars).at(-1)?.close ?? null;
}

export function atrLevels(price, atrValue, { stopMult = 1.5, targetMult = 3 } = {}) {
  if (!(price > 0)) return { stop: null, target: null };
  const unit = Number.isFinite(atrValue) && atrValue > 0 ? atrValue : price * 0.02;
  const stop = Math.max(0.01, price - stopMult * unit);
  const target = price + targetMult * unit;
  return { stop: round(stop, 4), target: round(target, 4), atr: round(unit, 4) };
}

export { round };
