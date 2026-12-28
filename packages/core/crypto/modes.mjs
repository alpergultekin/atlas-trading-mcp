// Long-only crypto modes. Daily modes look at completed daily closes and return the coins to hold; the backtest and
// the paper service call the same functions. The panic and dip modes look at completed 5-minute bars.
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
  { id: "crypto_panic", label: "Kripto Panik Alımı", intraday: true,
    description: "Bütün piyasa bir saatte sert düşünce çakılan coinin tepkisini alır, 24 saat sonra satar.",
    params: { marketDrop: 2, coinDrop: 10, holdMs: 24 * 3_600_000, stopPercent: 30, slots: 10 },
    result: "2023-2026 testi: 26 panik günü, büyük coinlerde işlem başına +%11,4 (24 işlem). Sinyal yılda birkaç gün gelir." },
  { id: "crypto_dip", label: "Kripto Dip Tepkisi", intraday: true,
    description: "Son 24 saatin ortalamasından en az %8 aşağı düşen coini ilk yükselişinde alır, 24 saat sonra satar.",
    params: { belowAverage: 8, holdMs: 24 * 3_600_000, stopPercent: 10, slots: 10 },
    result: "Test, işlem başına: 2022 −%0,3, 2023-Mart 2024 +%3,0, Mart 2024-2026 +%1,6. 2022'de hesap yarıya indi, son 1 yılda −%8, Yahoo'nun son 60 gününde 55 coinle −%15." },
  { id: "crypto_breakout", label: "Kripto Kırılım", description: "BTC yükselirken yeni zirve yapan coinleri alır, dip kırılınca çıkar.",
    params: { entry: 55, exit: 20, average: 50 }, pick: breakout,
    result: "2022-2026 testi: yılda +%12,2, en derin düşüş %41" },
  { id: "crypto_momentum", label: "Kripto Momentum", description: "BTC yükselirken son iki haftanın en güçlü coinleri arasında geçiş yapar.",
    params: { lookback: 14, average: 50 }, pick: momentum,
    result: "2022-2026 testi: yılda −%4,0, en derin düşüş %63" },
  { id: "crypto_trend", label: "Kripto Trend", description: "Kısa ortalaması uzun ortalamasının üstünde olan coinleri tutar.",
    params: { fast: 30, slow: 50 }, pick: trend,
    result: "2022-2026 testi: yılda −%8,6, en derin düşüş %64" }
]);
export const HOLD_BTC_TEXT = "Kıyas: yalnızca BTC tutmak 2022-2026'da yılda +%11,5, en derin düşüş %67. Geçmiş sonuç gelecek için güvence değildir.";

export function getCryptoMode(id) {
  const mode = CRYPTO_MODES.find(item => item.id === id);
  if (!mode) throw new Error("Bilinmeyen kripto modu");
  return mode;
}

export function listCryptoModes() {
  return CRYPTO_MODES.map(({ id, label, description, result, intraday = false }) => ({ id, label, description, result, intraday }));
}

/** Coins to hold until the next daily close, strongest first. `history` maps a symbol to its completed closes. */
export function cryptoTargets(mode, history, held = [], params = mode.params) {
  return mode.pick(history, held, params)
    .sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol))
    .slice(0, CRYPTO_MAX_POSITIONS)
    .map(({ symbol, reason }) => ({ symbol, reason }));
}

const FIVE_MINUTES = 300_000;

/** Percent change over the last hour of completed 5-minute bars, or null when bars are missing, old or have a gap. */
export function lastHour(bars, now) {
  const done = (bars || []).filter(bar => bar.time + FIVE_MINUTES <= now);
  const last = done.at(-1), base = done.at(-13);
  if (!last || !base || now - last.time > 3 * FIVE_MINUTES || last.time - base.time !== 12 * FIVE_MINUTES) return null;
  return { change: pct(last.close, base.close), rising: last.close > last.open, time: last.time };
}

/** True for a coin that crashed together with Bitcoin and has just printed its first rising bar. */
export function panicSignal(coin, market, { marketDrop, coinDrop }) {
  return Boolean(coin && market && market.change <= -marketDrop && coin.change <= -coinDrop && coin.rising);
}

const DAY_BARS = 288;
// Yahoo leaves out some 5-minute bars, so a day with a few holes still counts.
const MIN_DAY_BARS = 230;

/** Percent distance of the last completed bar from the mean close of the last 24 hours, or null when too few bars exist. */
export function belowDayAverage(bars, now) {
  const done = (bars || []).filter(bar => bar.time + FIVE_MINUTES <= now);
  const last = done.at(-1);
  if (!last || now - last.time > 3 * FIVE_MINUTES) return null;
  const day = done.filter(bar => bar.time > last.time - DAY_BARS * FIVE_MINUTES);
  if (day.length < MIN_DAY_BARS) return null;
  const average = day.reduce((sum, bar) => sum + bar.close, 0) / day.length;
  return { change: pct(last.close, average), rising: last.close > last.open, time: last.time };
}
