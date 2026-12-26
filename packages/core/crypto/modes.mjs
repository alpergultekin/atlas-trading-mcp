// Long-only crypto modes. Each looks at completed daily closes only and returns the coins to hold.
// The backtest and the paper service call the same functions.
import { ema } from "../modes/daily-metrics.mjs";

export const CRYPTO_MAX_POSITIONS = 3;
const MARKET = "BTC";

const pct = (now, then) => (now / then - 1) * 100;
const show = value => `%${value.toFixed(1)}`;

function ret(closes, days) {
  return closes.length > days ? pct(closes.at(-1), closes.at(-1 - days)) : null;
}

function aboveAverage(closes, length) {
  const average = ema(closes, length);
  return average != null && closes.at(-1) > average;
}

// When Bitcoin is below its long average nearly every coin falls with it, so no mode opens or keeps a position.
function marketUp(history, length) {
  return aboveAverage(history[MARKET] || [], length);
}

function trend(history, _held, { fast, slow }) {
  const picks = [];
  for (const [symbol, closes] of Object.entries(history)) {
    const quick = ema(closes, fast), long = ema(closes, slow);
    if (quick == null || long == null || !(closes.at(-1) > quick && quick > long)) continue;
    picks.push({ symbol, score: pct(quick, long), reason: `Fiyat EMA${fast} üstünde, EMA${fast} EMA${slow} üstünde` });
  }
  return picks;
}

function momentum(history, _held, { lookback, average }) {
  if (!marketUp(history, average)) return [];
  const picks = [];
  for (const [symbol, closes] of Object.entries(history)) {
    const change = ret(closes, lookback);
    if (change > 0) picks.push({ symbol, score: change, reason: `Son ${lookback} günde ${show(change)}, BTC EMA${average} üstünde` });
  }
  return picks;
}

function breakout(history, held, { entry, exit, average }) {
  if (!marketUp(history, average)) return [];
  const picks = [];
  for (const [symbol, closes] of Object.entries(history)) {
    if (closes.length <= entry) continue;
    const price = closes.at(-1);
    const owned = held.includes(symbol);
    const level = owned ? Math.min(...closes.slice(-1 - exit, -1)) : Math.max(...closes.slice(-1 - entry, -1));
    if (owned ? price < level : price <= level) continue;
    // A coin already held keeps its place: a new breakout never pushes it out.
    picks.push({ symbol, score: (owned ? 1e6 : 0) + (ret(closes, entry) ?? 0),
      reason: owned ? `${exit} günlük dibin üstünde` : `${entry} günlük kapanış zirvesi aşıldı` });
  }
  return picks;
}

// Settings were chosen on 2018-2021 closes; `test` is one later run on 2022 to May 2026 with 0.3% cost per side.
// See docs/crypto-research.tr.md. Yearly return and worst fall are percentages.
export const CRYPTO_MODES = Object.freeze([
  { id: "crypto_breakout", label: "Kripto Kırılım", description: "BTC yükselirken yeni zirve yapan coinleri alır, dip kırılınca çıkar.",
    params: { entry: 55, exit: 20, average: 50 }, pick: breakout, test: { yearly: 12.2, drawdown: 41, trades: 118 } },
  { id: "crypto_momentum", label: "Kripto Momentum", description: "BTC yükselirken son iki haftanın en güçlü coinleri arasında geçiş yapar.",
    params: { lookback: 14, average: 50 }, pick: momentum, test: { yearly: -4.0, drawdown: 63, trades: 796 } },
  { id: "crypto_trend", label: "Kripto Trend", description: "Kısa ortalaması uzun ortalamasının üstünde olan coinleri tutar.",
    params: { fast: 30, slow: 50 }, pick: trend, test: { yearly: -8.6, drawdown: 64, trades: 374 } }
]);
export const HOLD_BTC_TEST = Object.freeze({ yearly: 11.5, drawdown: 67 });

export function getCryptoMode(id) {
  const mode = CRYPTO_MODES.find(item => item.id === id);
  if (!mode) throw new Error("Bilinmeyen kripto modu");
  return mode;
}

export function listCryptoModes() {
  return CRYPTO_MODES.map(({ id, label, description, test }) => ({ id, label, description, test }));
}

/** Coins to hold until the next daily close, strongest first. `history` maps a symbol to its completed closes. */
export function cryptoTargets(mode, history, held = [], params = mode.params) {
  return mode.pick(history, held, params)
    .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol))
    .slice(0, CRYPTO_MAX_POSITIONS)
    .map(({ symbol, reason }) => ({ symbol, reason }));
}
