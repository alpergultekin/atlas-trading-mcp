import { hold, normalizeDecision, usdQuotes } from "./contract.mjs";
import { validDailyBars } from "./daily-metrics.mjs";

// The rule and this list are exactly what was tested on 2005-2026 prices: docs/trend-club-research.tr.md
export const TREND_CLUB_UNIVERSE = Object.freeze((
  "AAPL MSFT NVDA AMZN GOOGL META TSLA AVGO NFLX AMD ORCL CRM ADBE CSCO INTC QCOM TXN AMAT INTU NOW IBM ACN ADP PANW CRWD SNOW NET SHOP UBER ANET ARM SMCI MU LRCX KLAC ADI MRVL SNPS CDNS ASML " +
  "JPM V MA BAC WFC GS MS BLK SCHW AXP C UNH JNJ LLY MRK ABBV TMO ABT DHR ISRG AMGN GILD PFE SYK VRTX XOM CVX COP SLB EOG GE CAT HON UNP UPS BA DE LMT RTX GEV WMT PG HD COST KO PEP MCD NKE SBUX LOW TGT DIS BKNG " +
  "PLTR COIN APP HOOD MSTR RDDT VST CEG SOFI AFRM RBLX DKNG MARA IONQ RKLB SNDK DELL TER VRT MOD NBIS ASTS LITE COHR GLW BE POWL ALAB CRDO TLN WDC STX CIEN APH HPE CLS NVT ETN OKTA"
).split(" "));
export const TREND_CLUB_SLOTS = 3;

const BASE_DAYS = 20, MAX_DEPTH = 0.15, VOLUME_RATIO = 1.2, MAX_CHASE = 1.05, MIN_REWARD = 2;
const MIN_PRICE = 5, MIN_DOLLAR_VOLUME = 5e6, STRENGTH_DAYS = 63, MIN_COVERAGE = 0.9, MAX_SIGNAL_AGE_DAYS = 5;

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const average = (bars, i, length) => (i + 1 < length ? null : mean(bars.slice(i + 1 - length, i + 1).map(bar => bar.close)));

// Daily bars are stamped during the New York session, so the UTC day is the trading day.
function completedBars(bars, date) {
  const today = Date.parse(date);
  return validDailyBars(bars).filter(bar => bar.time < today).map(bar => ({ ...bar, day: new Date(bar.time).toISOString().slice(0, 10) }));
}

// Signals compare months apart, so earlier prices are put on the dividend-adjusted scale of the last close.
function adjusted(bars) {
  const last = bars.at(-1);
  const base = last?.adjusted > 0 ? last.adjusted / last.close : 1;
  return bars.map(bar => {
    const scale = bar.adjusted > 0 ? bar.adjusted / bar.close / base : 1;
    return { ...bar, high: bar.high * scale, low: bar.low * scale, close: bar.close * scale };
  });
}

function breakout(symbol, raw, marketReturn) {
  const bars = adjusted(raw);
  const i = bars.length - 1;
  if (i < 200) return null;
  const { close, low, volume } = bars[i];
  const base = bars.slice(i - BASE_DAYS, i);
  const pivot = Math.max(...base.map(bar => bar.high));
  const floor = Math.min(...base.map(bar => bar.low));
  const usualVolume = mean(bars.slice(i - 10, i).map(bar => bar.volume || 0));
  const averages = [50, 100, 200].map(length => average(bars, i, length));
  const strength = close / bars[i - STRENGTH_DAYS].close - 1;
  if (!(close > pivot && bars[i - 1].close <= pivot && close <= pivot * MAX_CHASE)) return null;
  if ((pivot - floor) / pivot > MAX_DEPTH || !(volume >= VOLUME_RATIO * usualVolume)) return null;
  if (!(close > averages[0] && close > averages[2]) || !(strength > marketReturn)) return null;
  if (close < MIN_PRICE || usualVolume * close < MIN_DOLLAR_VOLUME) return null;
  // The low of the breakout day, or an average at most 2% under it.
  const stop = Math.min(low, ...averages.filter(value => value < low && value >= low * 0.98));
  const reward = pivot + (pivot - floor) - close;
  if (!(close > stop) || reward / (close - stop) < MIN_REWARD) return null;
  return { symbol, pivot, stop, volumeRatio: volume / usualVolume, strengthPct: (strength - marketReturn) * 100 };
}

// Replays the completed days since the buy, so days with the bot switched off are not missed.
function review(position, raw, weakDays, signalDate) {
  if (!raw.length || raw.at(-1).day !== signalDate) return { symbol: position.symbol, waiting: true };
  const opened = position.sessionDate || signalDate;
  let stop = Number.isFinite(position.stop) ? position.stop : 0;
  for (let i = raw.findIndex(bar => bar.day >= opened); i >= 0 && i < raw.length; i += 1) {
    const { close, day } = raw[i];
    if (close > position.averageEntry) stop = Math.max(stop, average(raw, i, 50) || 0);
    if (close < stop) return { symbol: position.symbol, stop, exit: `${day} kapanışı ${stop.toFixed(2)} $ stopunun altında` };
    if (weakDays.has(day)) return { symbol: position.symbol, stop, exit: `QQQ ${day} günü 50 günlük ortalamasının altında kapandı` };
  }
  return { symbol: position.symbol, stop, exit: null };
}

// Built only from days completed before `date`: yesterday's breakouts to buy and holdings to sell today.
export function trendClubPlan(histories = {}, date, positions = []) {
  const market = completedBars(histories.QQQ, date);
  const signalDate = market.at(-1)?.day || null;
  const age = signalDate ? (Date.parse(date) - Date.parse(signalDate)) / 86_400_000 : Infinity;
  const empty = { ready: false, signalDate, screened: 0, picks: [], holdings: [] };
  if (market.length <= 200 || age > MAX_SIGNAL_AGE_DAYS) return empty;
  const weakDays = new Set(market.filter((bar, i) => i >= 49 && bar.close < average(market, i, 50)).map(bar => bar.day));
  const scaled = adjusted(market);
  const marketReturn = scaled.at(-1).close / scaled.at(-1 - STRENGTH_DAYS).close - 1;
  const current = [];
  for (const symbol of TREND_CLUB_UNIVERSE) {
    const raw = completedBars(histories[symbol], date);
    if (raw.at(-1)?.day === signalDate) current.push([symbol, raw]);
  }
  const holdings = positions.map(position => review(position, completedBars(histories[position.symbol], date), weakDays, signalDate));
  const ready = current.length >= TREND_CLUB_UNIVERSE.length * MIN_COVERAGE;
  const marketOk = !weakDays.has(signalDate);
  const picks = ready && marketOk
    ? current.map(([symbol, raw]) => breakout(symbol, raw, marketReturn)).filter(Boolean).sort((a, b) => b.strengthPct - a.strengthPct)
    : [];
  return { ready, signalDate, marketOk, screened: current.length, picks, holdings };
}

export const trendClubMode = {
  id: "trend_club",
  label: "Trend Kulübü",
  timeframe: "1d",
  active: true,
  comingSoon: false,
  paperOnly: true,
  decide({ quotes, positions = [], clock, plan }) {
    if (clock?.phase !== "regular") return hold("Trend Kulübü · normal seans bekleniyor");
    if (!plan?.ready && !plan?.holdings?.length) return hold("Trend Kulübü · hisse geçmişi tamamlanmadı · işlem yapılmıyor");
    const held = new Set(positions.map(position => position.symbol));
    const priced = new Set(usdQuotes(quotes).map(quote => quote.symbol));
    const holdings = plan.holdings.filter(item => held.has(item.symbol));
    const sells = holdings.filter(item => item.exit).map(item => normalizeDecision({
      action: "sell", symbol: item.symbol, reason: `Trend Kulübü · ${item.symbol} · ${item.exit}`
    }));
    // A hold with a stop only raises the stop that the dashboard shows.
    const kept = holdings.filter(item => !item.exit).map(item => normalizeDecision({
      action: "hold", symbol: item.symbol, stop: item.stop,
      reason: item.waiting ? `Trend Kulübü · ${item.symbol} geçmişi bekleniyor` : `Trend Kulübü · ${item.symbol} elde · kapanış stopu ${item.stop.toFixed(2)} $`
    }));
    const leaving = new Set(sells.map(item => item.symbol));
    const free = TREND_CLUB_SLOTS - positions.length + leaving.size;
    const buys = plan.picks.filter(pick => !held.has(pick.symbol) && priced.has(pick.symbol)).slice(0, Math.max(0, free)).map(pick => normalizeDecision({
      action: "buy", symbol: pick.symbol, stop: pick.stop,
      reason: `Trend Kulübü · ${pick.symbol} ${pick.pivot.toFixed(2)} $ direncini hacimle kırdı · hacim ${pick.volumeRatio.toFixed(1)} kat`
    }));
    const decisions = [...sells, ...kept, ...buys];
    if (decisions.length) return decisions;
    if (!plan.marketOk) return hold("Trend Kulübü · QQQ 50 günlük ortalamasının altında · yeni alım yok");
    return hold(plan.picks.length ? "Trend Kulübü · kırılan hisseler için fiyat bekleniyor" : "Trend Kulübü · dün kurala uyan kırılım yok");
  }
};
