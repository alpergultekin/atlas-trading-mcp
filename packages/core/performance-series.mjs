const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const PERFORMANCE_SERIES_FILE = "performance-series.json";
export const PERFORMANCE_SERIES_SCHEMA = "atlas.performance-series.v1";
export const SERIES_MAX_AGE_MS = 40 * DAY_MS;
export const BOT_MIN_INTERVAL_MS = 60_000;
export const MAX_SERIES_POINTS = 4000;
export const DEFAULT_PERFORMANCE_PERIOD = "since_cost";
export const SERIES_24H_MIN_SPAN_MS = 20 * HOUR_MS;
export const DAILY_PNL_24H_METHOD_LABEL = "Son 24s / günlük K/Z";

export const PERFORMANCE_PERIODS = Object.freeze({
  "24h": Object.freeze({
    id: "24h",
    label: "Son 24 saat",
    shortLabel: "24s",
    durationMs: DAY_MS,
    allowWeightedFallback: false,
    quotePeriod: null,
    historyDays: null,
    tradingDays: null,
    insufficientLabel: "Son 24 saat"
  }),
  "1d": Object.freeze({
    id: "1d",
    label: "1 Gün",
    shortLabel: "1G",
    durationMs: DAY_MS,
    allowWeightedFallback: true,
    quotePeriod: "1D",
    historyDays: 1,
    tradingDays: 1,
    insufficientLabel: "1 Gün"
  }),
  "1w": Object.freeze({
    id: "1w",
    label: "1 Hafta",
    shortLabel: "1H",
    durationMs: 7 * DAY_MS,
    allowWeightedFallback: true,
    quotePeriod: "1W",
    historyDays: 7,
    tradingDays: 5,
    insufficientLabel: "1 Hafta"
  }),
  "1m": Object.freeze({
    id: "1m",
    label: "1 Ay",
    shortLabel: "1A",
    durationMs: 30 * DAY_MS,
    allowWeightedFallback: true,
    quotePeriod: "1M",
    historyDays: 30,
    tradingDays: 21,
    insufficientLabel: "1 Ay"
  }),
  since_cost: Object.freeze({
    id: "since_cost",
    label: "Maliyet bazlı",
    shortLabel: "Maliyet",
    durationMs: null,
    allowWeightedFallback: false,
    quotePeriod: null,
    historyDays: null,
    tradingDays: null,
    insufficientLabel: "Maliyet bazlı"
  })
});

export const PERFORMANCE_PERIOD_IDS = Object.freeze(Object.keys(PERFORMANCE_PERIODS));

const cents = value => Math.round(value * 100) / 100;
const pctRound = value => Math.round(value * 100) / 100;

function finitePositive(value) {
  return Number.isFinite(value) && value > 0;
}

function isoTime(value) {
  const ms = typeof value === "number" ? value : Date.parse(value || "");
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function timeMs(value) {
  const ms = typeof value === "number" ? value : Date.parse(value || "");
  return Number.isFinite(ms) ? ms : null;
}

export function resolvePerformancePeriod(period) {
  const id = typeof period === "string" ? period.trim() : "";
  return PERFORMANCE_PERIODS[id] || PERFORMANCE_PERIODS[DEFAULT_PERFORMANCE_PERIOD];
}

export function emptyPerformanceSeries() {
  return {
    schema: PERFORMANCE_SERIES_SCHEMA,
    bot: [],
    portfolio: []
  };
}

function normalizeBotPoint(point) {
  const at = isoTime(point?.at);
  if (!at) return null;
  const sleeves = {};
  const source = point?.sleeves && typeof point.sleeves === "object" ? point.sleeves : {};
  for (const [id, row] of Object.entries(source)) {
    if (!id || !Number.isFinite(row?.equity)) continue;
    sleeves[id] = {
      equity: cents(row.equity),
      capital: finitePositive(row.capital) ? cents(row.capital) : null
    };
  }
  if (!Number.isFinite(point?.totalEquity) && !Object.keys(sleeves).length) return null;
  const totalEquity = Number.isFinite(point.totalEquity)
    ? cents(point.totalEquity)
    : cents(Object.values(sleeves).reduce((sum, row) => sum + row.equity, 0));
  return {
    at,
    sleeves,
    totalEquity,
    totalCapital: finitePositive(point.totalCapital) ? cents(point.totalCapital) : null
  };
}

function normalizePortfolioPoint(point) {
  const at = isoTime(point?.at || point?.capturedAt);
  const capturedAt = isoTime(point?.capturedAt || point?.at);
  if (!at || !capturedAt) return null;
  if (!finitePositive(point?.marketValue)) return null;
  return {
    at,
    capturedAt,
    marketValue: cents(point.marketValue),
    costBasis: finitePositive(point.costBasis) ? cents(point.costBasis) : null,
    currency: "USD",
    positionCount: Number.isInteger(point.positionCount) ? point.positionCount : null
  };
}

export function normalizePerformanceSeries(raw) {
  const series = emptyPerformanceSeries();
  if (!raw || typeof raw !== "object") return series;
  series.bot = (Array.isArray(raw.bot) ? raw.bot : []).map(normalizeBotPoint).filter(Boolean)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  series.portfolio = (Array.isArray(raw.portfolio) ? raw.portfolio : []).map(normalizePortfolioPoint).filter(Boolean)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  return series;
}

function prunePoints(points, now) {
  const cutoff = now - SERIES_MAX_AGE_MS;
  const kept = points.filter(point => {
    const at = timeMs(point.at);
    return at != null && at >= cutoff && at <= now + 60_000;
  });
  if (kept.length <= MAX_SERIES_POINTS) return kept;
  return kept.slice(kept.length - MAX_SERIES_POINTS);
}

export function prunePerformanceSeries(series, now = Date.now()) {
  const next = normalizePerformanceSeries(series);
  next.bot = prunePoints(next.bot, now);
  next.portfolio = prunePoints(next.portfolio, now);
  return next;
}

function positionMarketValue(position) {
  if (Number.isFinite(position?.positionValue)) return position.positionValue;
  if (finitePositive(position?.price) && finitePositive(position?.quantity)) {
    return position.price * position.quantity;
  }
  return null;
}

function positionCostBasis(position) {
  if (!finitePositive(position?.averageCost) || !finitePositive(position?.quantity)) return null;
  return position.averageCost * position.quantity;
}

export function usdPortfolioTotals(positions) {
  let marketValue = 0;
  let costBasis = 0;
  let count = 0;
  let missingCost = false;
  for (const position of Array.isArray(positions) ? positions : []) {
    if (!position || position.currency !== "USD") continue;
    const value = positionMarketValue(position);
    if (value === null) return null;
    const cost = positionCostBasis(position);
    if (cost === null) missingCost = true;
    else costBasis += cost;
    marketValue += value;
    count += 1;
  }
  if (!count || !(marketValue > 0)) return null;
  return {
    marketValue: cents(marketValue),
    costBasis: missingCost || !(costBasis > 0) ? null : cents(costBasis),
    positionCount: count,
    currency: "USD"
  };
}

export function botSeriesPoint({ sleeves = [], combined = null, now = Date.now() } = {}) {
  const at = isoTime(now);
  if (!at) return null;
  const rows = {};
  let totalEquity = 0;
  let totalCapital = 0;
  for (const sleeve of Array.isArray(sleeves) ? sleeves : []) {
    if (!sleeve?.id || !Number.isFinite(sleeve.equity)) continue;
    rows[sleeve.id] = {
      equity: cents(sleeve.equity),
      capital: finitePositive(sleeve.capital) ? cents(sleeve.capital) : null
    };
    totalEquity += sleeve.equity;
    if (finitePositive(sleeve.capital)) totalCapital += sleeve.capital;
  }
  if (Number.isFinite(combined?.totalEquity)) totalEquity = combined.totalEquity;
  if (finitePositive(combined?.totalCapital)) totalCapital = combined.totalCapital;
  if (!Object.keys(rows).length && !Number.isFinite(totalEquity)) return null;
  return {
    at,
    sleeves: rows,
    totalEquity: cents(totalEquity),
    totalCapital: totalCapital > 0 ? cents(totalCapital) : null
  };
}

export function portfolioSeriesPoint(snapshot, now = Date.now()) {
  if (!snapshot || !Array.isArray(snapshot.positions)) return null;
  const totals = usdPortfolioTotals(snapshot.positions);
  if (!totals) return null;
  const capturedAt = isoTime(snapshot.capturedAt) || isoTime(now);
  if (!capturedAt) return null;
  return {
    at: capturedAt,
    capturedAt,
    marketValue: totals.marketValue,
    costBasis: totals.costBasis,
    currency: "USD",
    positionCount: totals.positionCount
  };
}

function sameBotValues(a, b) {
  if (!a || !b) return false;
  if (a.totalEquity !== b.totalEquity) return false;
  const ids = new Set([...Object.keys(a.sleeves || {}), ...Object.keys(b.sleeves || {})]);
  for (const id of ids) {
    if ((a.sleeves?.[id]?.equity ?? null) !== (b.sleeves?.[id]?.equity ?? null)) return false;
  }
  return true;
}

export function appendBotPoint(series, point, now = Date.now()) {
  const next = prunePerformanceSeries(series, now);
  const normalized = normalizeBotPoint(point);
  if (!normalized) return next;
  const last = next.bot.at(-1);
  if (last) {
    if (last.at === normalized.at) {
      next.bot[next.bot.length - 1] = normalized;
      return next;
    }
    const elapsed = Date.parse(normalized.at) - Date.parse(last.at);
    if (elapsed < BOT_MIN_INTERVAL_MS && sameBotValues(last, normalized)) return next;
  }
  next.bot.push(normalized);
  next.bot = prunePoints(next.bot, now);
  return next;
}

export function appendPortfolioPoint(series, point, now = Date.now()) {
  const next = prunePerformanceSeries(series, now);
  const normalized = normalizePortfolioPoint(point);
  if (!normalized) return next;
  const last = next.portfolio.at(-1);
  if (last && last.capturedAt === normalized.capturedAt) return next;
  if (last && last.at === normalized.at && last.marketValue === normalized.marketValue && last.costBasis === normalized.costBasis) {
    return next;
  }
  next.portfolio.push(normalized);
  next.portfolio = prunePoints(next.portfolio, now);
  return next;
}

export function recordPerformanceSeries(series, {
  sleeves = [],
  combined = null,
  portfolioSnapshot = null,
  portfolioFresh = false,
  now = Date.now()
} = {}) {
  let next = prunePerformanceSeries(series, now);
  const botPoint = botSeriesPoint({ sleeves, combined, now });
  if (botPoint) next = appendBotPoint(next, botPoint, now);
  if (portfolioFresh && portfolioSnapshot) {
    const portfolioPoint = portfolioSeriesPoint(portfolioSnapshot, now);
    if (portfolioPoint) next = appendPortfolioPoint(next, portfolioPoint, now);
  }
  return next;
}

function coverageSlackMs(durationMs) {
  if (!(durationMs > 0)) return 0;
  return Math.min(durationMs * 0.15, 3 * HOUR_MS);
}

function findWindowPoints(points, now, durationMs) {
  const list = Array.isArray(points) ? points : [];
  if (list.length < 2) {
    return { ok: false, firstAt: list[0]?.at || null, start: null, end: null };
  }
  const windowStart = now - durationMs;
  const slack = coverageSlackMs(durationMs);
  let start = null;
  for (const point of list) {
    const at = timeMs(point.at);
    if (at == null) continue;
    if (at <= windowStart) start = point;
  }
  if (!start) {
    const first = list[0];
    const firstAt = timeMs(first?.at);
    if (firstAt != null && firstAt <= windowStart + slack) start = first;
  }
  const end = list.at(-1);
  const startAt = timeMs(start?.at);
  const endAt = timeMs(end?.at);
  if (!start || !end || startAt == null || endAt == null || !(endAt > startAt)) {
    return { ok: false, firstAt: list[0]?.at || null, start: null, end: null };
  }
  if (startAt > windowStart + slack) {
    return { ok: false, firstAt: list[0]?.at || null, start: null, end: null };
  }
  return { ok: true, firstAt: list[0]?.at || start.at, start, end };
}

function windowReturnFromPoints(window, valueOf) {
  if (!window.ok) {
    return { available: false, firstAt: window.firstAt, startAt: null, endAt: null, startValue: null, endValue: null, pnl: null, returnPct: null };
  }
  const startValue = valueOf(window.start);
  const endValue = valueOf(window.end);
  if (!finitePositive(startValue) || !Number.isFinite(endValue)) {
    return { available: false, firstAt: window.firstAt, startAt: window.start.at, endAt: window.end.at, startValue: null, endValue: null, pnl: null, returnPct: null };
  }
  const pnl = endValue - startValue;
  return {
    available: true,
    firstAt: window.firstAt,
    startAt: window.start.at,
    endAt: window.end.at,
    startValue: cents(startValue),
    endValue: cents(endValue),
    pnl: cents(pnl),
    returnPct: pctRound((pnl / startValue) * 100)
  };
}

export function snapshotWindowReturn(points, valueOf, now, durationMs) {
  return windowReturnFromPoints(findWindowPoints(points, now, durationMs), valueOf);
}

export function snapshotSpanReturn(points, valueOf, minSpanMs) {
  const list = Array.isArray(points) ? points : [];
  if (list.length < 2) {
    return { available: false, firstAt: list[0]?.at || null, startAt: null, endAt: null, startValue: null, endValue: null, pnl: null, returnPct: null };
  }
  const start = list[0];
  const end = list.at(-1);
  const startAt = timeMs(start?.at);
  const endAt = timeMs(end?.at);
  if (startAt == null || endAt == null || !(endAt - startAt >= minSpanMs) || !(endAt > startAt)) {
    return { available: false, firstAt: start?.at || null, startAt: null, endAt: null, startValue: null, endValue: null, pnl: null, returnPct: null };
  }
  return windowReturnFromPoints({ ok: true, firstAt: start.at, start, end }, valueOf);
}

export function firstSeriesAt(points) {
  return Array.isArray(points) && points[0]?.at ? points[0].at : null;
}

function quoteList(quotes) {
  if (Array.isArray(quotes?.snapshot?.quotes)) return quotes.snapshot.quotes;
  if (Array.isArray(quotes?.quotes)) return quotes.quotes;
  if (Array.isArray(quotes)) return quotes;
  return [];
}

function historyBars(dailyHistory, symbol) {
  const saved = dailyHistory?.[symbol];
  if (Array.isArray(saved)) return saved;
  if (Array.isArray(saved?.bars)) return saved.bars;
  return [];
}

function barTimeMs(bar) {
  if (Number.isFinite(bar?.time) && bar.time > 1e12) return bar.time;
  if (Number.isFinite(bar?.time) && bar.time > 1e9) return bar.time * 1000;
  return timeMs(bar?.time || bar?.date);
}

function barClose(bar) {
  if (finitePositive(bar?.adjusted)) return bar.adjusted;
  if (finitePositive(bar?.close)) return bar.close;
  return null;
}

export function historyPeriodReturn(bars, historyDays, tradingDays = null, currentPrice = null, now = Date.now()) {
  const list = (Array.isArray(bars) ? bars : [])
    .map(bar => ({ time: barTimeMs(bar), close: barClose(bar) }))
    .filter(bar => bar.time != null && finitePositive(bar.close))
    .sort((a, b) => a.time - b.time);
  if (list.length < 2 && !(list.length >= 1 && finitePositive(currentPrice))) return null;
  const latest = list.at(-1);
  const liveEnd = finitePositive(currentPrice) && Math.abs(currentPrice - latest.close) / latest.close > 0.0005;
  const endPrice = liveEnd ? currentPrice : latest.close;
  const endAtMs = liveEnd ? now : latest.time;
  let base = null;
  if (historyDays === 1 || tradingDays === 1) {
    base = liveEnd ? latest : list.at(-2);
  } else if (Number.isInteger(tradingDays) && tradingDays > 1) {
    base = liveEnd
      ? (list.length >= tradingDays ? list.at(-tradingDays) : null)
      : (list.length > tradingDays ? list.at(-(tradingDays + 1)) : null);
  }
  if (!base && historyDays > 1) {
    base = list.findLast(bar => bar.time <= endAtMs - historyDays * DAY_MS);
  }
  if (!base || !finitePositive(base.close) || !finitePositive(endPrice)) return null;
  if (historyDays !== 1 && tradingDays !== 1 && base.time < endAtMs - ((historyDays || 0) + 7) * DAY_MS) return null;
  return {
    returnPct: pctRound((endPrice / base.close - 1) * 100),
    startPrice: base.close,
    endPrice,
    startAt: new Date(base.time).toISOString(),
    endAt: new Date(endAtMs).toISOString()
  };
}

export function positionDailyPnl(position) {
  if (Number.isFinite(position?.dailyPnl)) return position.dailyPnl;
  if (position?.dailyReturnUnit === "percent") return null;
  if (Number.isFinite(position?.dailyReturn) && position?.dailyReturnUnit !== "percent") {
    return position.dailyReturn;
  }
  return null;
}

export function positionDailyReturnPct(position) {
  if (Number.isFinite(position?.dailyReturnPct)) return position.dailyReturnPct;
  const marketValue = positionMarketValue(position);
  const dailyPnl = positionDailyPnl(position);
  if (!Number.isFinite(marketValue) || !Number.isFinite(dailyPnl)) return null;
  const prevValue = marketValue - dailyPnl;
  if (!(prevValue > 0)) return null;
  return pctRound((dailyPnl / prevValue) * 100);
}

export function usdDailyPnlReturn(positions, { methodLabel = null } = {}) {
  const usd = (Array.isArray(positions) ? positions : []).filter(position => position?.currency === "USD");
  if (!usd.length) return null;
  let totalDailyPnl = 0;
  let totalPrevValue = 0;
  let endValue = 0;
  const rows = [];
  for (const position of usd) {
    const marketValue = positionMarketValue(position);
    const dailyPnl = positionDailyPnl(position);
    if (!Number.isFinite(marketValue) || !Number.isFinite(dailyPnl)) return null;
    const prevValue = marketValue - dailyPnl;
    if (!(prevValue > 0)) return null;
    totalDailyPnl += dailyPnl;
    totalPrevValue += prevValue;
    endValue += marketValue;
    rows.push({
      symbol: position.symbol,
      marketValue: cents(marketValue),
      periodPnl: cents(dailyPnl),
      periodReturnPct: pctRound((dailyPnl / prevValue) * 100),
      startValue: cents(prevValue),
      endValue: cents(marketValue)
    });
  }
  if (!(totalPrevValue > 0)) return null;
  return {
    returnPct: pctRound((totalDailyPnl / totalPrevValue) * 100),
    pnl: cents(totalDailyPnl),
    startValue: cents(totalPrevValue),
    endValue: cents(endValue),
    startAt: null,
    endAt: null,
    positions: rows,
    sources: ["daily_pnl"],
    methodLabel: methodLabel || `Mevcut ${usd.length} USD hissenin 1 Gün Atlas günlük K/Z getirisi`
  };
}

function hourlyBars(hourlyHistory, symbol) {
  const saved = hourlyHistory?.[symbol];
  if (Array.isArray(saved)) return saved;
  if (Array.isArray(saved?.bars)) return saved.bars;
  return [];
}

export function hourlyPeriodReturn(bars, { now = Date.now(), currentPrice = null, durationMs = DAY_MS } = {}) {
  const list = (Array.isArray(bars) ? bars : [])
    .map(bar => ({ time: barTimeMs(bar), close: barClose(bar) }))
    .filter(bar => bar.time != null && finitePositive(bar.close))
    .sort((a, b) => a.time - b.time);
  if (!list.length) return null;
  const latest = list.at(-1);
  const liveEnd = finitePositive(currentPrice);
  const endPrice = liveEnd ? currentPrice : latest.close;
  const endAtMs = liveEnd ? now : latest.time;
  const target = endAtMs - durationMs;
  let base = list.findLast(bar => bar.time <= target);
  if (!base) {
    const priorSession = list.findLast(bar => bar.time < latest.time && bar.time <= target + 6 * HOUR_MS);
    base = priorSession || null;
  }
  if (!base) {
    const previous = list.findLast(bar => bar.time < endAtMs - 12 * HOUR_MS);
    base = previous || null;
  }
  if (!base || !finitePositive(base.close) || !finitePositive(endPrice)) return null;
  if (base.time > target + 6 * HOUR_MS) return null;
  return {
    returnPct: pctRound((endPrice / base.close - 1) * 100),
    startPrice: base.close,
    endPrice,
    startAt: new Date(base.time).toISOString(),
    endAt: new Date(endAtMs).toISOString()
  };
}

export function weightedUsdHourlyReturn({
  positions = [],
  hourlyHistory = null,
  now = Date.now()
} = {}) {
  const usd = (Array.isArray(positions) ? positions : []).filter(position => position?.currency === "USD");
  if (!usd.length) return null;
  let startValue = 0;
  let endValue = 0;
  let startAt = null;
  let endAt = null;
  const rows = [];
  const sources = new Set();
  for (const position of usd) {
    const quantity = Number(position.quantity);
    const marketValue = positionMarketValue(position);
    const hourly = hourlyPeriodReturn(hourlyBars(hourlyHistory, position.symbol), {
      now,
      currentPrice: Number.isFinite(position.price) ? position.price : null
    });
    let rowStart;
    let rowEnd;
    let periodReturnPct;
    let startPrice = null;
    let endPrice = null;
    if (hourly) {
      periodReturnPct = hourly.returnPct;
      startPrice = hourly.startPrice;
      endPrice = hourly.endPrice;
      if (finitePositive(quantity) && finitePositive(hourly.startPrice) && finitePositive(hourly.endPrice)) {
        rowStart = quantity * hourly.startPrice;
        rowEnd = quantity * hourly.endPrice;
      } else if (finitePositive(marketValue)) {
        const derived = periodPnlFromReturn(marketValue, hourly.returnPct);
        if (!derived) return null;
        rowStart = derived.startValue;
        rowEnd = derived.endValue;
      } else {
        return null;
      }
      sources.add("hourly");
      if (!startAt || hourly.startAt < startAt) startAt = hourly.startAt;
      if (!endAt || hourly.endAt > endAt) endAt = hourly.endAt;
    } else {
      const dailyPnl = positionDailyPnl(position);
      if (!Number.isFinite(marketValue) || !Number.isFinite(dailyPnl)) return null;
      const prevValue = marketValue - dailyPnl;
      if (!(prevValue > 0)) return null;
      rowStart = prevValue;
      rowEnd = marketValue;
      periodReturnPct = pctRound((dailyPnl / prevValue) * 100);
      sources.add("daily_pnl");
    }
    startValue += rowStart;
    endValue += rowEnd;
    rows.push({
      symbol: position.symbol,
      marketValue: finitePositive(marketValue) ? cents(marketValue) : cents(rowEnd),
      periodPnl: cents(rowEnd - rowStart),
      periodReturnPct,
      startValue: cents(rowStart),
      endValue: cents(rowEnd),
      startPrice,
      endPrice
    });
  }
  if (!(startValue > 0)) return null;
  const pnl = endValue - startValue;
  const onlyHourly = sources.size === 1 && sources.has("hourly");
  const onlyDaily = sources.size === 1 && sources.has("daily_pnl");
  return {
    returnPct: pctRound((pnl / startValue) * 100),
    pnl: cents(pnl),
    startValue: cents(startValue),
    endValue: cents(endValue),
    startAt,
    endAt,
    positions: rows,
    sources: [...sources],
    method: onlyHourly ? "hourly_prices" : onlyDaily ? "daily_pnl" : "hourly_prices",
    methodLabel: onlyHourly
      ? `Mevcut ${usd.length} USD hissenin Son 24 saat ağırlıklı saatlik fiyat getirisi`
      : onlyDaily
        ? DAILY_PNL_24H_METHOD_LABEL
        : `Mevcut ${usd.length} USD hissenin Son 24 saat ağırlıklı getirisi · saatlik fiyat ve günlük K/Z`
  };
}

function periodPnlFromReturn(marketValue, returnPct) {
  if (!Number.isFinite(marketValue) || !Number.isFinite(returnPct) || returnPct <= -100) return null;
  const startValue = marketValue / (1 + returnPct / 100);
  if (!(startValue > 0)) return null;
  return {
    startValue: cents(startValue),
    endValue: cents(marketValue),
    pnl: cents(marketValue - startValue)
  };
}

export function weightedUsdHistoryReturn({
  positions = [],
  dailyHistory = null,
  period
} = {}) {
  const spec = resolvePerformancePeriod(period);
  if (!spec.allowWeightedFallback) return null;
  const usd = (Array.isArray(positions) ? positions : []).filter(position => position?.currency === "USD");
  if (!usd.length) return null;
  let startValue = 0;
  let endValue = 0;
  let startAt = null;
  let endAt = null;
  const rows = [];
  for (const position of usd) {
    const history = historyPeriodReturn(
      historyBars(dailyHistory, position.symbol),
      spec.historyDays,
      spec.tradingDays,
      Number.isFinite(position.price) ? position.price : null
    );
    if (!history) return null;
    const quantity = Number(position.quantity);
    const marketValue = positionMarketValue(position);
    let rowStart;
    let rowEnd;
    if (finitePositive(quantity) && finitePositive(history.startPrice) && finitePositive(history.endPrice)) {
      rowStart = quantity * history.startPrice;
      rowEnd = quantity * history.endPrice;
    } else if (finitePositive(marketValue)) {
      const derived = periodPnlFromReturn(marketValue, history.returnPct);
      if (!derived) return null;
      rowStart = derived.startValue;
      rowEnd = derived.endValue;
    } else {
      return null;
    }
    startValue += rowStart;
    endValue += rowEnd;
    rows.push({
      symbol: position.symbol,
      marketValue: finitePositive(marketValue) ? cents(marketValue) : cents(rowEnd),
      periodPnl: cents(rowEnd - rowStart),
      periodReturnPct: history.returnPct,
      startValue: cents(rowStart),
      endValue: cents(rowEnd),
      startPrice: history.startPrice,
      endPrice: history.endPrice
    });
    if (!startAt || history.startAt < startAt) startAt = history.startAt;
    if (!endAt || history.endAt > endAt) endAt = history.endAt;
  }
  if (!(startValue > 0)) return null;
  const pnl = endValue - startValue;
  return {
    returnPct: pctRound((pnl / startValue) * 100),
    pnl: cents(pnl),
    startValue: cents(startValue),
    endValue: cents(endValue),
    startAt,
    endAt,
    positions: rows,
    sources: ["history"],
    methodLabel: `Mevcut ${usd.length} USD hissenin ${spec.label} ağırlıklı fiyat getirisi`
  };
}

function quotePeriodReturn(quote, quotePeriod) {
  if (!quote || !quotePeriod) return null;
  const value = quote.returns?.[quotePeriod];
  if (Number.isFinite(value)) return value;
  if (quotePeriod === "1D" && quote.changeUnit === "percent" && Number.isFinite(quote.change)) return quote.change;
  return null;
}

export function weightedUsdPeriodChange({
  positions = [],
  quotes = null,
  dailyHistory = null,
  period
} = {}) {
  const spec = resolvePerformancePeriod(period);
  if (!spec.allowWeightedFallback) return null;
  const usd = (Array.isArray(positions) ? positions : []).filter(position => position?.currency === "USD");
  if (!usd.length) return null;
  const quotesBySymbol = new Map();
  for (const quote of quoteList(quotes)) {
    if (!quote?.symbol) continue;
    if (quote.currency && quote.currency !== "USD") continue;
    if (quote.market && quote.market !== "US") continue;
    quotesBySymbol.set(quote.symbol, quote);
  }

  const historyWeighted = weightedUsdHistoryReturn({ positions: usd, dailyHistory, period });
  if (historyWeighted) return historyWeighted;

  let weightSum = 0;
  let startValue = 0;
  let endValue = 0;
  let startAt = null;
  let endAt = null;
  const sources = new Set();
  const rows = [];

  for (const position of usd) {
    const weight = positionMarketValue(position);
    if (!finitePositive(weight)) return null;
    let change = null;
    let source = null;
    let rowPnl = null;
    let rowStartValue = null;
    let rowStart = null;
    let rowEnd = null;

    const quoteChange = quotePeriodReturn(quotesBySymbol.get(position.symbol), spec.quotePeriod);
    if (Number.isFinite(quoteChange)) {
      change = quoteChange;
      source = "quote";
    }
    if (change === null && spec.id === "1d") {
      const dailyPct = positionDailyReturnPct(position);
      const dailyPnl = positionDailyPnl(position);
      if (Number.isFinite(dailyPct) && Number.isFinite(dailyPnl)) {
        change = dailyPct;
        source = "daily_pnl";
        rowPnl = dailyPnl;
        rowStartValue = weight - dailyPnl;
      }
    }
    if (!Number.isFinite(change)) return null;
    const derived = rowPnl === null ? periodPnlFromReturn(weight, change) : {
      startValue: cents(rowStartValue),
      endValue: cents(weight),
      pnl: cents(rowPnl)
    };
    if (!derived) return null;
    weightSum += weight;
    startValue += derived.startValue;
    endValue += derived.endValue;
    sources.add(source);
    rows.push({
      symbol: position.symbol,
      marketValue: cents(weight),
      periodPnl: derived.pnl,
      periodReturnPct: pctRound(change),
      startValue: derived.startValue,
      endValue: derived.endValue
    });
    if (rowStart && (!startAt || rowStart < startAt)) startAt = rowStart;
    if (rowEnd && (!endAt || rowEnd > endAt)) endAt = rowEnd;
  }

  if (!(weightSum > 0) || !(startValue > 0)) return null;
  const pnl = endValue - startValue;
  const sourceLabel = sources.size === 1 && sources.has("quote")
    ? "Atlas kotasyon"
    : sources.size === 1 && sources.has("daily_pnl")
      ? "Atlas günlük K/Z tutarı"
      : "Atlas kotasyon ve günlük K/Z";
  return {
    returnPct: pctRound((pnl / startValue) * 100),
    pnl: cents(pnl),
    startValue: cents(startValue),
    endValue: cents(endValue),
    startAt,
    endAt,
    positions: rows,
    sources: [...sources],
    methodLabel: sources.size === 1 && sources.has("daily_pnl")
      ? `Mevcut ${usd.length} USD hissenin 1 Gün Atlas günlük K/Z getirisi`
      : `Mevcut ${usd.length} USD hissenin ${spec.label} ağırlıklı fiyat getirisi · ${sourceLabel}`
  };
}

export function insufficientHistoryReason(period, firstAt) {
  const spec = resolvePerformancePeriod(period);
  const first = firstAt ? new Date(firstAt).toLocaleString("tr-TR") : null;
  return first
    ? `${spec.insufficientLabel} karşılaştırması için henüz yeterli geçmiş birikmedi · İlk kayıt: ${first}`
    : `${spec.insufficientLabel} karşılaştırması için henüz yeterli geçmiş birikmedi`;
}

export function formatPeriodWindow(startAt, endAt) {
  if (!startAt && !endAt) return null;
  const start = startAt ? new Date(startAt).toLocaleString("tr-TR") : "—";
  const end = endAt ? new Date(endAt).toLocaleString("tr-TR") : "—";
  return `${start} – ${end}`;
}
