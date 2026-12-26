// Replays daily closes through the same mode functions the paper service uses.
import { CRYPTO_MAX_POSITIONS, cryptoTargets } from "./modes.mjs";

const DAY = 86_400_000;
const WARMUP = 150;

function summary(curve, trades, held) {
  if (curve.length < 2) return null;
  let peak = curve[0].equity, drawdown = 0;
  for (const { equity } of curve) {
    peak = Math.max(peak, equity);
    drawdown = Math.max(drawdown, 1 - equity / peak);
  }
  const growth = curve.at(-1).equity / curve[0].equity;
  const daily = curve.slice(1).map((point, i) => point.equity / curve[i].equity - 1);
  const mean = daily.reduce((sum, v) => sum + v, 0) / daily.length;
  const deviation = Math.sqrt(daily.reduce((sum, v) => sum + (v - mean) ** 2, 0) / daily.length);
  const byYear = {};
  let base = curve[0].equity;
  for (const [i, point] of curve.entries()) {
    const year = point.date.slice(0, 4);
    if (curve[i + 1]?.date.slice(0, 4) !== year) {
      byYear[year] = (point.equity / base - 1) * 100;
      base = point.equity;
    }
  }
  return { from: curve[0].date, to: curve.at(-1).date, returnPercent: (growth - 1) * 100,
    yearlyPercent: (growth ** (365 / (curve.length - 1)) - 1) * 100, maxDrawdownPercent: drawdown * 100,
    sharpe: deviation ? mean / deviation * Math.sqrt(365) : 0, trades, investedPercent: held / (curve.length - 1) * 100, byYear };
}

/**
 * `series` maps a symbol to [{ date: "YYYY-MM-DD", close }] in order. A choice made on one close is filled at the
 * NEXT day's close, so no price decides and fills a trade at once. `costPercent` is fee plus spread per side.
 */
export function runCryptoBacktest({ series, mode, params = mode?.params, from, to, costPercent = 0.3, hold = null }) {
  const prices = Object.fromEntries(Object.entries(series).map(([symbol, bars]) => [symbol, new Map(bars.map(b => [b.date, b.close]))]));
  const dates = [];
  for (let at = Date.parse(from); at <= Date.parse(to); at += DAY) dates.push(new Date(at).toISOString().slice(0, 10));
  const index = Object.fromEntries(Object.entries(series).map(([symbol, bars]) => [symbol, new Map(bars.map((b, i) => [b.date, i]))]));
  const cost = costPercent / 100;
  let cash = 1, coins = {}, wanted = null, trades = 0, invested = 0;
  const curve = [];
  const worth = date => cash + Object.entries(coins).reduce((sum, [s, q]) => sum + q * prices[s].get(date), 0);
  for (const date of dates) {
    if (Object.keys(coins).some(symbol => !prices[symbol].has(date)) || !prices.BTC.has(date)) continue;
    if (wanted) {
      const keep = wanted.filter(symbol => prices[symbol].has(date));
      for (const symbol of Object.keys(coins)) {
        if (keep.includes(symbol)) continue;
        cash += coins[symbol] * prices[symbol].get(date) * (1 - cost);
        delete coins[symbol];
        trades += 1;
      }
      const slot = worth(date) / (hold ? hold.length : CRYPTO_MAX_POSITIONS);
      for (const symbol of keep) {
        const spend = Math.min(slot, cash);
        if (coins[symbol] || spend < slot * .2) continue;
        cash -= spend;
        coins[symbol] = spend * (1 - cost) / prices[symbol].get(date);
        trades += 1;
      }
    }
    const equity = worth(date);
    curve.push({ date, equity });
    if (equity > 0) invested += 1 - cash / equity;
    if (hold) { wanted = hold; continue; }
    const history = {};
    for (const [symbol, bars] of Object.entries(series)) {
      const end = index[symbol].get(date);
      if (end >= WARMUP) history[symbol] = bars.slice(Math.max(0, end - 399), end + 1).map(b => b.close);
    }
    wanted = cryptoTargets(mode, history, Object.keys(coins), params).map(t => t.symbol);
  }
  return summary(curve, trades, invested);
}
