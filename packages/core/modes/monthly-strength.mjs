import { hold, normalizeDecision, usdQuotes } from "./contract.mjs";
import { validDailyBars } from "./daily-metrics.mjs";

// The rule and this list are exactly what was tested on 2007-2026 prices: docs/stock-rotation-research.tr.md
export const MONTHLY_STRENGTH_UNIVERSE = Object.freeze([
  "SPY", "QQQ", "IWM", "DIA", "SMH", "XLK", "XLF", "XLE", "XLV", "XLI", "XLY", "XLP",
  "XLU", "XLB", "GLD", "SLV", "TLT", "IEF", "DBC", "USO", "UUP", "EFA", "EEM"
]);
export const MONTHLY_STRENGTH_SLOTS = 3;
const RETURN_BARS = 252;
const TREND_BARS = 200;
const MIN_SLOT_SHARE = 0.05;

// Daily bars are stamped at the New York open, so the UTC day is the trading day.
const barDate = bar => new Date(bar.time).toISOString().slice(0, 10);
const MAX_SIGNAL_AGE_DAYS = 7;
const adjustedClose = bar => (bar.adjusted > 0 ? bar.adjusted : bar.close);

// Picks for the month of `date`, from closes before that month only, so the list cannot change mid-month.
export function monthlyStrengthPlan(histories = {}, date) {
  const month = String(date || "").slice(0, 7);
  const monthStart = `${month}-01`;
  const missing = [];
  const rows = [];
  let signalDate = null;
  for (const symbol of MONTHLY_STRENGTH_UNIVERSE) {
    const bars = validDailyBars(histories[symbol]).filter(bar => barDate(bar) < monthStart);
    if (bars.length <= RETURN_BARS) { missing.push(symbol); continue; }
    const last = barDate(bars.at(-1));
    if (!signalDate || last > signalDate) signalDate = last;
    const closes = bars.map(adjustedClose);
    const price = closes.at(-1);
    const average = closes.slice(-TREND_BARS).reduce((sum, value) => sum + value, 0) / TREND_BARS;
    rows.push({ symbol, last, returnPct: (price / closes.at(-1 - RETURN_BARS) - 1) * 100, aboveTrend: price > average });
  }
  for (const row of rows) if (row.last !== signalDate) missing.push(row.symbol);
  const signalAge = signalDate ? (Date.parse(monthStart) - Date.parse(signalDate)) / 86_400_000 : Infinity;
  if (signalAge > MAX_SIGNAL_AGE_DAYS) missing.push(...rows.map(row => row.symbol).filter(symbol => !missing.includes(symbol)));
  // A partial list would pick the wrong funds, so an incomplete download never trades.
  if (missing.length) return { ready: false, month, signalDate, missing, picks: [] };
  const picks = rows
    .filter(row => row.aboveTrend && row.returnPct > 0)
    .sort((a, b) => b.returnPct - a.returnPct)
    .slice(0, MONTHLY_STRENGTH_SLOTS)
    .map(({ symbol, returnPct }) => ({ symbol, returnPct }));
  return { ready: true, month, signalDate, missing, picks };
}

// One third of the account per fund; existing positions are left alone, as in the test.
export function monthlySlotQuantity({ cash, equity, price, policy }) {
  const slot = equity * Math.min(100, policy.maxTotalExposurePercent) / 100 / MONTHLY_STRENGTH_SLOTS;
  const value = Math.min(slot, cash, policy.maxOrderValue);
  if (!(price > 0) || value < equity * MIN_SLOT_SHARE) return 0;
  return Math.floor(value / price * 1e6) / 1e6;
}

export const monthlyStrengthMode = {
  id: "monthly_strength",
  label: "Aylık Güçlü 3",
  timeframe: "1mo",
  active: true,
  comingSoon: false,
  paperOnly: true,
  decide({ quotes, positions = [], clock, plan }) {
    if (!plan?.ready) {
      const names = plan?.missing?.length ? ` (${plan.missing.slice(0, 4).join(", ")})` : "";
      return hold(`Aylık Güçlü 3 · fon geçmişi tamamlanmadı${names} · işlem yapılmıyor`);
    }
    if (clock?.phase !== "regular") return hold("Aylık Güçlü 3 · normal seans bekleniyor");
    const wanted = new Set(plan.picks.map(pick => pick.symbol));
    const held = new Set(positions.map(position => position.symbol));
    const priced = new Set(usdQuotes(quotes).map(quote => quote.symbol));
    const sells = positions.filter(position => !wanted.has(position.symbol)).map(position => normalizeDecision({
      action: "sell",
      symbol: position.symbol,
      reason: `Aylık Güçlü 3 · ${position.symbol} bu ayın listesinde değil`
    }));
    const buys = plan.picks.filter(pick => !held.has(pick.symbol) && priced.has(pick.symbol)).map(pick => normalizeDecision({
      action: "buy",
      symbol: pick.symbol,
      reason: `Aylık Güçlü 3 · ${pick.symbol} son 12 ayda %${pick.returnPct.toFixed(1)} · 200 günlük ortalamanın üstünde`
    }));
    if (sells.length || buys.length) return [...sells, ...buys];
    if (!wanted.size) return hold("Aylık Güçlü 3 · bu ay koşulu sağlayan fon yok · nakitte bekleniyor");
    const waiting = plan.picks.filter(pick => !held.has(pick.symbol)).map(pick => pick.symbol);
    if (waiting.length) return hold(`Aylık Güçlü 3 · ${waiting.join(", ")} için fiyat bekleniyor`);
    return hold(`Aylık Güçlü 3 · ${[...wanted].join(", ")} elde · liste gelecek ay yenilenir`);
  }
};
