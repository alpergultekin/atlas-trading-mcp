import { ATLAS_QUOTE_MAX_AGE_MS, evaluateSnapshotFreshness } from "./snapshot-status.mjs";
import { getStrategyMode } from "./strategy-modes.mjs";
import {
  DEFAULT_PERFORMANCE_PERIOD,
  firstSeriesAt,
  formatPeriodWindow,
  insufficientHistoryReason,
  resolvePerformancePeriod,
  snapshotWindowReturn,
  weightedUsdPeriodChange
} from "./performance-series.mjs";

const cents = value => Math.round(value * 100) / 100;
const pctRound = value => Math.round(value * 100) / 100;

export const PORTFOLIO_COMPARISON_REASONS = Object.freeze({
  missing: "Mevcut portföy verisi bekleniyor · Midas Atlas portföy tablosunu Atlas Connect ile bağla",
  emptyUsd: "Görünen portföyde USD pozisyonu yok. TRY/BIST pozisyonları karşılaştırmaya alınmaz.",
  missingCost: "USD pozisyonlarının maliyet tabanı okunamadı. Karşılaştırma için Atlas tablosunda ortalama maliyet görünür olmalı."
});

export const TRY_SEPARATE_NOTE = "TRY/BIST pozisyonları ayrı tutuldu; USD karşılaştırmasına dahil edilmedi.";

export const SINCE_COST_METHOD_LABEL = "Maliyet bazlı · bot başlangıcından / portföy ortalama maliyetinden bugüne";
export const SNAPSHOT_METHOD_LABEL = "Kayıtlı anlık görüntüler";

function finitePositive(value) {
  return Number.isFinite(value) && value > 0;
}

function completedTradeCount(trades) {
  return (Array.isArray(trades) ? trades : []).filter(trade => trade?.side === "sell" || trade?.side === "stop").length;
}

function formatPoints(value) {
  const abs = Math.abs(value).toFixed(2).replace(".", ",");
  if (value > 0) return `+${abs} puan`;
  if (value < 0) return `-${abs} puan`;
  return "0,00 puan";
}

function formatPctLabel(value) {
  return Math.abs(value).toFixed(2).replace(".", ",");
}

export function alphaSummary(alphaPctPoints, scopeLabel = "Bot") {
  if (!Number.isFinite(alphaPctPoints)) return null;
  if (alphaPctPoints > 0.005) {
    return `${scopeLabel} mevcut USD portföyünün %${formatPctLabel(alphaPctPoints)} puan önünde`;
  }
  if (alphaPctPoints < -0.005) {
    return `${scopeLabel} mevcut USD portföyünün %${formatPctLabel(alphaPctPoints)} puan gerisinde`;
  }
  return `${scopeLabel} ve mevcut USD portföyü aynı getiride`;
}

function unwrapPortfolio(portfolio) {
  if (!portfolio || typeof portfolio !== "object") {
    return { snapshot: null, staleHint: false };
  }
  if (portfolio.snapshot && typeof portfolio.snapshot === "object") {
    return { snapshot: portfolio.snapshot, staleHint: portfolio.stale === true };
  }
  if (Array.isArray(portfolio.positions)) {
    return { snapshot: portfolio, staleHint: portfolio.stale === true };
  }
  return { snapshot: null, staleHint: false };
}

function freshnessOf(snapshot, now, staleHint) {
  if (!snapshot) {
    return {
      capturedAt: null,
      stale: false,
      freshness: "missing",
      ageMs: null,
      connected: false
    };
  }
  const evaluated = evaluateSnapshotFreshness(snapshot, now, ATLAS_QUOTE_MAX_AGE_MS);
  const stale = evaluated.stale || staleHint === true;
  return {
    capturedAt: evaluated.lastReadAt || (typeof snapshot.capturedAt === "string" ? snapshot.capturedAt : null),
    stale,
    freshness: stale ? "stale" : "fresh",
    ageMs: evaluated.ageMs,
    connected: !stale
  };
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

function summarizeUsdPortfolio(positions) {
  const usd = [];
  let tryCount = 0;
  let unknownCurrencyCount = 0;
  for (const position of Array.isArray(positions) ? positions : []) {
    if (!position || typeof position.symbol !== "string") continue;
    if (position.currency === "TRY") {
      tryCount += 1;
      continue;
    }
    if (position.currency !== "USD") {
      unknownCurrencyCount += 1;
      continue;
    }
    usd.push(position);
  }
  return { usd, tryCount, unknownCurrencyCount };
}

function portfolioMetrics(usdPositions) {
  let costBasis = 0;
  let marketValue = 0;
  const rows = [];
  for (const position of usdPositions) {
    const cost = positionCostBasis(position);
    const value = positionMarketValue(position);
    if (cost === null || value === null) return null;
    costBasis += cost;
    marketValue += value;
    const pnl = value - cost;
    rows.push({
      symbol: position.symbol,
      quantity: position.quantity,
      averageCost: position.averageCost,
      price: Number.isFinite(position.price) ? position.price : null,
      costBasis: cents(cost),
      marketValue: cents(value),
      unrealizedPnl: cents(pnl),
      returnPct: cost > 0 ? pctRound((pnl / cost) * 100) : null,
      dailyReturn: Number.isFinite(position.dailyReturn) ? position.dailyReturn : null
    });
  }
  if (!(costBasis > 0)) return null;
  const unrealizedPnl = marketValue - costBasis;
  const ranked = [...rows].sort((a, b) => b.unrealizedPnl - a.unrealizedPnl);
  return {
    currency: "USD",
    costBasis: cents(costBasis),
    marketValue: cents(marketValue),
    unrealizedPnl: cents(unrealizedPnl),
    returnPct: pctRound((unrealizedPnl / costBasis) * 100),
    sinceCostReturnPct: pctRound((unrealizedPnl / costBasis) * 100),
    sinceCostPnl: cents(unrealizedPnl),
    openPositions: rows.length,
    topWinner: ranked[0] ? { symbol: ranked[0].symbol, unrealizedPnl: ranked[0].unrealizedPnl, returnPct: ranked[0].returnPct } : null,
    topLoser: ranked.length ? { symbol: ranked.at(-1).symbol, unrealizedPnl: ranked.at(-1).unrealizedPnl, returnPct: ranked.at(-1).returnPct } : null,
    positions: rows
  };
}

function sleeveModeMeta(sleeve) {
  const mode = sleeve?.mode || sleeve?.ledger?.mode || null;
  const modeLabel = sleeve?.modeLabel || getStrategyMode(mode)?.label || mode || null;
  return { mode, modeLabel };
}

function botScopeMetrics({ scope, sleeveId, name, mode, modeLabel, capital, equity, positions, trades, dayStartEquity, ledgerDate }) {
  const startCapital = Number(capital);
  const currentEquity = Number(equity);
  if (!finitePositive(startCapital) || !Number.isFinite(currentEquity)) return null;
  const pnl = currentEquity - startCapital;
  const symbols = [...new Set((Array.isArray(positions) ? positions : []).map(item => item?.symbol).filter(Boolean))];
  return {
    scope,
    sleeveId: sleeveId || null,
    name: name || (scope === "total" ? "Tüm kovalar" : "Seçili kova"),
    mode: mode || null,
    modeLabel: modeLabel || null,
    capital: cents(startCapital),
    equity: cents(currentEquity),
    pnl: cents(pnl),
    returnPct: pctRound((pnl / startCapital) * 100),
    sinceCostReturnPct: pctRound((pnl / startCapital) * 100),
    sinceCostPnl: cents(pnl),
    openPositions: Array.isArray(positions) ? positions.length : 0,
    completedTrades: completedTradeCount(trades),
    symbols,
    dayStartEquity: finitePositive(dayStartEquity) ? cents(dayStartEquity) : null,
    ledgerDate: typeof ledgerDate === "string" ? ledgerDate : null
  };
}

function sleeveMetrics(sleeve) {
  if (!sleeve) return null;
  const { mode, modeLabel } = sleeveModeMeta(sleeve);
  return botScopeMetrics({
    scope: "sleeve",
    sleeveId: sleeve.id,
    name: sleeve.name,
    mode,
    modeLabel,
    capital: sleeve.capital,
    equity: sleeve.equity,
    positions: sleeve.positions,
    trades: sleeve.trades,
    dayStartEquity: sleeve.ledger?.dayStartEquity ?? sleeve.dayStartEquity,
    ledgerDate: sleeve.ledger?.date ?? sleeve.date
  });
}

function totalMetrics(sleeves, combined) {
  const list = Array.isArray(sleeves) ? sleeves : [];
  const capital = Number.isFinite(combined?.totalCapital)
    ? combined.totalCapital
    : list.reduce((sum, sleeve) => sum + (Number(sleeve.capital) || 0), 0);
  const equity = Number.isFinite(combined?.totalEquity)
    ? combined.totalEquity
    : list.reduce((sum, sleeve) => sum + (Number(sleeve.equity) || 0), 0);
  const positions = list.flatMap(sleeve => Array.isArray(sleeve.positions) ? sleeve.positions : []);
  const trades = list.flatMap(sleeve => Array.isArray(sleeve.trades) ? sleeve.trades : []);
  const dayStarts = list.map(sleeve => sleeve.ledger?.dayStartEquity ?? sleeve.dayStartEquity).filter(finitePositive);
  const dayStartEquity = dayStarts.length === list.length && list.length
    ? dayStarts.reduce((sum, value) => sum + value, 0)
    : null;
  return botScopeMetrics({
    scope: "total",
    sleeveId: null,
    name: "Tüm kovalar",
    mode: null,
    modeLabel: null,
    capital,
    equity,
    positions,
    trades,
    dayStartEquity,
    ledgerDate: list[0]?.ledger?.date || list[0]?.date || null
  });
}

function overlapSymbols(botSymbols, portfolioPositions) {
  const portfolio = new Set((portfolioPositions || []).map(item => item.symbol));
  return (botSymbols || []).filter(symbol => portfolio.has(symbol));
}

function vsPortfolio(bot, portfolio, scopeLabel) {
  if (!bot || !portfolio || !Number.isFinite(bot.returnPct) || !Number.isFinite(portfolio.returnPct)) return null;
  const alphaPctPoints = pctRound(bot.returnPct - portfolio.returnPct);
  return {
    alphaPctPoints,
    alphaLabel: formatPoints(alphaPctPoints),
    summary: alphaSummary(alphaPctPoints, scopeLabel),
    commonSymbols: overlapSymbols(bot.symbols, portfolio.positions)
  };
}

function periodMeta(spec, { startAt = null, endAt = null, method = null, methodLabel = null, windowLabel = null } = {}) {
  return {
    period: spec.id,
    periodLabel: spec.label,
    periodShortLabel: spec.shortLabel,
    windowStart: startAt,
    windowEnd: endAt,
    windowLabel: windowLabel || formatPeriodWindow(startAt, endAt),
    method,
    methodLabel
  };
}

function applyPeriodReturn(metrics, periodReturn) {
  if (!metrics || !periodReturn?.available) return metrics;
  return {
    ...metrics,
    pnl: Number.isFinite(periodReturn.pnl) ? periodReturn.pnl : metrics.pnl,
    returnPct: periodReturn.returnPct,
    periodStartValue: periodReturn.startValue ?? null,
    periodEndValue: periodReturn.endValue ?? metrics.equity ?? metrics.marketValue ?? null
  };
}

function nyDate(now) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date(now));
}

function botDayReturn(metrics, now) {
  if (!metrics || !finitePositive(metrics.dayStartEquity) || !Number.isFinite(metrics.equity)) return null;
  if (metrics.ledgerDate && metrics.ledgerDate !== nyDate(now)) return null;
  const pnl = metrics.equity - metrics.dayStartEquity;
  return {
    available: true,
    startAt: metrics.ledgerDate ? `${metrics.ledgerDate}T00:00:00.000-05:00` : null,
    endAt: new Date(now).toISOString(),
    startValue: metrics.dayStartEquity,
    endValue: metrics.equity,
    pnl: cents(pnl),
    returnPct: pctRound((pnl / metrics.dayStartEquity) * 100),
    methodLabel: "Paper defterinin gün başı özsermayesi"
  };
}

function botSnapshotReturn(series, sleeveId, now, durationMs) {
  const points = Array.isArray(series?.bot) ? series.bot : [];
  return snapshotWindowReturn(points, point => {
    if (!sleeveId) return point.totalEquity;
    return point.sleeves?.[sleeveId]?.equity;
  }, now, durationMs);
}

function portfolioSnapshotReturn(series, now, durationMs) {
  return snapshotWindowReturn(series?.portfolio, point => point.marketValue, now, durationMs);
}

function emptyComparison({ reason, freshness, tryNote, sleeve, total, sleeves, spec, extra = {} }) {
  return {
    available: false,
    reason,
    capturedAt: freshness.capturedAt,
    stale: freshness.stale,
    freshness: freshness.freshness,
    ageMs: freshness.ageMs,
    tryPositionCount: tryNote ? tryNote.count : 0,
    tryNote: tryNote?.text || null,
    unknownCurrencyCount: tryNote?.unknownCurrencyCount || 0,
    sleeve,
    total,
    sleeves: sleeves || [],
    portfolio: null,
    vsSleeve: null,
    vsTotal: null,
    vsSleeves: [],
    ...periodMeta(spec),
    defaultPeriod: DEFAULT_PERFORMANCE_PERIOD,
    ...extra
  };
}

function resolvePeriodReturns({
  spec,
  sleeveRows,
  total,
  portfolio,
  usdPositions,
  series,
  quotes,
  dailyHistory,
  now
}) {
  if (spec.id === "since_cost") {
    const startAt = null;
    const endAt = new Date(now).toISOString();
    return {
      available: true,
      method: "since_cost",
      methodLabel: SINCE_COST_METHOD_LABEL,
      startAt,
      endAt,
      windowLabel: "Bot başlangıcından / portföy ortalama maliyetinden bugüne",
      botById: Object.fromEntries(sleeveRows.map(row => [row.sleeveId, {
        available: true,
        startValue: row.capital,
        endValue: row.equity,
        pnl: row.sinceCostPnl,
        returnPct: row.sinceCostReturnPct
      }])),
      botTotal: {
        available: true,
        startValue: total.capital,
        endValue: total.equity,
        pnl: total.sinceCostPnl,
        returnPct: total.sinceCostReturnPct
      },
      portfolio: {
        available: true,
        startValue: portfolio.costBasis,
        endValue: portfolio.marketValue,
        pnl: portfolio.sinceCostPnl,
        returnPct: portfolio.sinceCostReturnPct
      }
    };
  }

  const portfolioSnap = portfolioSnapshotReturn(series, now, spec.durationMs);
  const botTotalSnap = botSnapshotReturn(series, null, now, spec.durationMs);
  const botSleeveSnaps = Object.fromEntries(sleeveRows.map(row => [row.sleeveId, botSnapshotReturn(series, row.sleeveId, now, spec.durationMs)]));

  let botMethod = botTotalSnap.available && sleeveRows.every(row => botSleeveSnaps[row.sleeveId]?.available)
    ? "snapshots"
    : null;
  let botById = botSleeveSnaps;
  let botTotal = botTotalSnap;
  let botStartAt = botTotalSnap.startAt;
  let botEndAt = botTotalSnap.endAt;
  let botMethodLabel = SNAPSHOT_METHOD_LABEL;

  if (!botMethod && spec.id === "1d") {
    const dayTotal = botDayReturn(total, now);
    const daySleeves = Object.fromEntries(sleeveRows.map(row => [row.sleeveId, botDayReturn(row, now)]));
    if (dayTotal?.available && sleeveRows.every(row => daySleeves[row.sleeveId]?.available)) {
      botMethod = "ledger_day";
      botById = daySleeves;
      botTotal = dayTotal;
      botStartAt = dayTotal.startAt;
      botEndAt = dayTotal.endAt;
      botMethodLabel = dayTotal.methodLabel;
    }
  }

  let portfolioReturn = portfolioSnap.available
    ? { ...portfolioSnap, method: "snapshots", methodLabel: SNAPSHOT_METHOD_LABEL }
    : null;

  if (!portfolioReturn && spec.allowWeightedFallback) {
    const weighted = weightedUsdPeriodChange({
      positions: usdPositions,
      quotes,
      dailyHistory,
      period: spec.id
    });
    if (weighted) {
      portfolioReturn = {
        available: true,
        startAt: weighted.startAt,
        endAt: weighted.endAt || new Date(now).toISOString(),
        startValue: null,
        endValue: portfolio.marketValue,
        pnl: null,
        returnPct: weighted.returnPct,
        method: "weighted_change",
        methodLabel: weighted.methodLabel
      };
    }
  }

  if (!botMethod || !portfolioReturn) {
    const firstAt = firstSeriesAt(series?.portfolio) || firstSeriesAt(series?.bot);
    return {
      available: false,
      reason: insufficientHistoryReason(spec.id, firstAt),
      firstAt
    };
  }

  const startCandidates = [botStartAt, portfolioReturn.startAt].filter(Boolean).sort();
  const endCandidates = [botEndAt, portfolioReturn.endAt].filter(Boolean).sort();
  const method = portfolioReturn.method === "weighted_change" || botMethod !== "snapshots"
    ? (portfolioReturn.method === "weighted_change" ? "weighted_change" : botMethod)
    : "snapshots";
  const methodLabel = portfolioReturn.method === "weighted_change"
    ? portfolioReturn.methodLabel
    : botMethod === "ledger_day"
      ? `${botMethodLabel} · ${portfolioReturn.methodLabel}`
      : SNAPSHOT_METHOD_LABEL;

  return {
    available: true,
    method,
    methodLabel,
    startAt: startCandidates[0] || portfolioReturn.startAt || botStartAt,
    endAt: endCandidates.at(-1) || portfolioReturn.endAt || botEndAt,
    botById,
    botTotal,
    portfolio: portfolioReturn
  };
}

export function compareBotToPortfolio({
  sleeves = [],
  activeSleeveId = null,
  combined = null,
  portfolio = null,
  now = Date.now(),
  period = DEFAULT_PERFORMANCE_PERIOD,
  series = null,
  quotes = null,
  dailyHistory = null
} = {}) {
  const spec = resolvePerformancePeriod(period);
  const list = Array.isArray(sleeves) ? sleeves : [];
  const sleeveRows = list.map(sleeveMetrics).filter(Boolean);
  const active = list.find(item => item.id === activeSleeveId) || list[0] || null;
  const sleeve = sleeveMetrics(active);
  const total = totalMetrics(list, combined);
  const { snapshot, staleHint } = unwrapPortfolio(portfolio);
  const freshness = freshnessOf(snapshot, now, staleHint);

  if (!snapshot || !Array.isArray(snapshot.positions) || !snapshot.positions.length) {
    return emptyComparison({
      reason: PORTFOLIO_COMPARISON_REASONS.missing,
      freshness,
      tryNote: null,
      sleeve,
      total,
      sleeves: sleeveRows,
      spec
    });
  }

  const { usd, tryCount, unknownCurrencyCount } = summarizeUsdPortfolio(snapshot.positions);
  const tryNote = tryCount > 0
    ? { count: tryCount, unknownCurrencyCount, text: TRY_SEPARATE_NOTE }
    : { count: 0, unknownCurrencyCount, text: null };

  if (!usd.length) {
    return emptyComparison({
      reason: PORTFOLIO_COMPARISON_REASONS.emptyUsd,
      freshness,
      tryNote,
      sleeve,
      total,
      sleeves: sleeveRows,
      spec
    });
  }

  const metrics = portfolioMetrics(usd);
  if (!metrics) {
    return emptyComparison({
      reason: PORTFOLIO_COMPARISON_REASONS.missingCost,
      freshness,
      tryNote,
      sleeve,
      total,
      sleeves: sleeveRows,
      spec
    });
  }

  const resolved = resolvePeriodReturns({
    spec,
    sleeveRows,
    total,
    portfolio: metrics,
    usdPositions: usd,
    series,
    quotes,
    dailyHistory,
    now
  });

  if (!resolved.available) {
    return emptyComparison({
      reason: resolved.reason,
      freshness,
      tryNote,
      sleeve,
      total,
      sleeves: sleeveRows,
      spec,
      extra: {
        firstRecordedAt: resolved.firstAt || null,
        portfolio: {
          currency: "USD",
          costBasis: metrics.costBasis,
          marketValue: metrics.marketValue,
          openPositions: metrics.openPositions
        }
      }
    });
  }

  const periodSleeves = sleeveRows.map(row => applyPeriodReturn(row, resolved.botById[row.sleeveId]));
  const periodSleeve = periodSleeves.find(row => row.sleeveId === sleeve?.sleeveId) || periodSleeves[0] || applyPeriodReturn(sleeve, resolved.botById[sleeve?.sleeveId]);
  const periodTotal = applyPeriodReturn(total, resolved.botTotal);
  const periodPortfolio = {
    ...metrics,
    unrealizedPnl: Number.isFinite(resolved.portfolio.pnl) ? resolved.portfolio.pnl : metrics.unrealizedPnl,
    returnPct: resolved.portfolio.returnPct,
    periodStartValue: resolved.portfolio.startValue,
    periodEndValue: resolved.portfolio.endValue ?? metrics.marketValue
  };
  const vsSleeves = periodSleeves.map(row => ({
    sleeveId: row.sleeveId,
    ...vsPortfolio(row, periodPortfolio, row.name ? `Bot (${row.name})` : "Bot")
  }));

  return {
    available: true,
    reason: null,
    capturedAt: freshness.capturedAt,
    stale: freshness.stale,
    freshness: freshness.freshness,
    ageMs: freshness.ageMs,
    tryPositionCount: tryCount,
    tryNote: tryNote.text,
    unknownCurrencyCount,
    sleeve: periodSleeve,
    total: periodTotal,
    sleeves: periodSleeves,
    portfolio: periodPortfolio,
    vsSleeve: vsPortfolio(periodSleeve, periodPortfolio, periodSleeve?.name ? `Bot (${periodSleeve.name})` : "Bot"),
    vsTotal: vsPortfolio(periodTotal, periodPortfolio, "Bot (tüm kovalar)"),
    vsSleeves,
    ...periodMeta(spec, resolved),
    defaultPeriod: DEFAULT_PERFORMANCE_PERIOD
  };
}
