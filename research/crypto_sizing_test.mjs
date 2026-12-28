// Run through crypto_sizing_test.py, which explains the test and writes the prices.
import { readFileSync } from "node:fs";
import { CRYPTO_MAX_POSITIONS, CRYPTO_MODES, cryptoTargets } from "../packages/core/crypto/modes.mjs";
import { runCryptoBacktest } from "../packages/core/crypto/backtest.mjs";

const series = JSON.parse(readFileSync(process.argv[2], "utf8"));
const COST = .003, WARMUP = 150;
const PERIODS = [["2019-2021", "2019-01-01", "2021-12-31"], ["2022 - Mart 2024", "2022-01-01", "2024-03-13"],
  ["Mart 2024 - Aralık 2026", "2024-03-14", "2026-12-21"], ["Son 1 yıl", "2025-12-22", "2026-12-21"]];
const at = Object.fromEntries(Object.entries(series).map(([s, bars]) => [s, new Map(bars.map((b, i) => [b.date, i]))]));

function volatility(closes, days = 20) {
  const steps = closes.slice(-days - 1).map((c, i, all) => i ? Math.log(c / all[i - 1]) : null).slice(1);
  const mean = steps.reduce((a, b) => a + b, 0) / steps.length;
  return Math.sqrt(steps.reduce((a, b) => a + (b - mean) ** 2, 0) / (steps.length - 1)) * 100;
}

// Same fills and costs as backtest.mjs; `part` says how much of a slot to buy.
function replay(mode, from, to, part) {
  let cash = 1, coins = {}, wanted = null;
  const curve = [], parts = [];
  for (let day = Date.parse(from); day <= Date.parse(to); day += 86_400_000) {
    const date = new Date(day).toISOString().slice(0, 10);
    const price = symbol => series[symbol][at[symbol].get(date)]?.close;
    if (!price("BTC") || Object.keys(coins).some(s => !price(s))) continue;
    const worth = () => cash + Object.entries(coins).reduce((sum, [s, q]) => sum + q * price(s), 0);
    if (wanted) {
      const keep = wanted.filter(({ symbol }) => price(symbol));
      for (const s of Object.keys(coins)) if (!keep.some(k => k.symbol === s)) { cash += coins[s] * price(s) * (1 - COST); delete coins[s]; }
      const slot = worth() / CRYPTO_MAX_POSITIONS;
      for (const { symbol, size } of keep) {
        const spend = Math.min(slot * size, cash);
        if (coins[symbol] || spend < slot * size * .2) continue;
        cash -= spend;
        coins[symbol] = spend * (1 - COST) / price(symbol);
        parts.push(size);
      }
    }
    curve.push(worth());
    const history = {};
    for (const [s, bars] of Object.entries(series)) {
      const end = at[s].get(date);
      if (end >= WARMUP) history[s] = bars.slice(Math.max(0, end - 399), end + 1).map(b => b.close);
    }
    wanted = cryptoTargets(mode, history, Object.keys(coins)).map(({ symbol }) => ({ symbol, size: part(history[symbol]) }));
  }
  let peak = 1, fall = 0;
  for (const v of curve) { peak = Math.max(peak, v); fall = Math.max(fall, 1 - v / peak); }
  const daily = curve.slice(1).map((v, i) => v / curve[i] - 1), mean = daily.reduce((a, b) => a + b, 0) / daily.length;
  const risk = Math.sqrt(daily.reduce((a, b) => a + (b - mean) ** 2, 0) / daily.length);
  return { total: curve.at(-1) - 1, fall, sharpe: risk ? mean / risk * Math.sqrt(365) : 0, part: parts.reduce((a, b) => a + b, 0) / (parts.length || 1), daily };
}

// 95% interval of the mean daily difference, in blocks of 20 days, shown per year.
function gap(a, b) {
  const d = a.map((v, i) => v - b[i]), n = Math.floor(d.length / 20), blocks = Array.from({ length: n }, (_, i) => d.slice(i * 20, i * 20 + 20).reduce((x, y) => x + y, 0) / 20);
  let seed = 1;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
  const means = Array.from({ length: 2000 }, () => Array.from({ length: n }, () => blocks[Math.floor(random() * n)]).reduce((x, y) => x + y, 0) / n * 365).sort((x, y) => x - y);
  return [means[50], means[1949]];
}

const pct = v => `${v < 0 ? "-" : "+"}%${Math.abs(v * 100).toFixed(1)}`;
const line = r => `${pct(r.total)} düşüş ${pct(r.fall).slice(1)} sharpe ${r.sharpe.toFixed(2)}`;
for (const mode of CRYPTO_MODES.filter(m => !m.intraday)) {
  const sized = target => closes => Math.min(1, target / volatility(closes));
  const [, from, to] = PERIODS[0];
  const target = [2, 3, 4].map(t => [replay(mode, from, to, sized(t)).sharpe, t]).sort((a, b) => b[0] - a[0])[0][1];
  console.log(`\n${mode.label} · hedef günlük %${target}`);
  for (const [name, start, end] of PERIODS) {
    const full = replay(mode, start, end, () => 1), small = replay(mode, start, end, sized(target)), flat = replay(mode, start, end, () => small.part);
    const check = runCryptoBacktest({ series, mode, from: start, to: end }).returnPercent / 100;
    if (Math.abs(check - full.total) > 1e-9) throw new Error(`Bot testiyle uyuşmuyor: ${check} ${full.total}`);
    const [low, high] = gap(small.daily, flat.daily);
    console.log(`${name.padEnd(24)} şimdiki ${line(full)} | oynaklığa göre ${line(small)} (ort. pay %${(small.part * 100).toFixed(0)}) | hep aynı pay ${line(flat)} | yıllık fark [${pct(low)}, ${pct(high)}]`);
  }
}
