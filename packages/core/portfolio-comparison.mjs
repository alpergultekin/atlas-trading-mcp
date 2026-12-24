import { ATLAS_QUOTE_MAX_AGE_MS, evaluateSnapshotFreshness } from "./snapshot-status.mjs";

const cents = value => Math.round(value * 100) / 100;
const pctRound = value => Math.round(value * 100) / 100;

export const PORTFOLIO_COMPARISON_REASONS = Object.freeze({
  missing: "Mevcut portföy verisi bekleniyor · Midas Atlas portföy tablosunu Atlas Connect ile bağla",
  emptyUsd: "Görünen portföyde USD pozisyonu yok. TRY/BIST pozisyonları karşılaştırmaya alınmaz.",
  missingCost: "USD pozisyonlarının maliyet tabanı okunamadı. Karşılaştırma için Atlas tablosunda ortalama maliyet görünür olmalı."
});

export const TRY_SEPARATE_NOTE = "TRY/BIST pozisyonları ayrı tutuldu; USD karşılaştırmasına dahil edilmedi.";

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
      returnPct: cost > 0 ? pctRound((pnl / cost) * 100) : null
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
    openPositions: rows.length,
    topWinner: ranked[0] ? { symbol: ranked[0].symbol, unrealizedPnl: ranked[0].unrealizedPnl, returnPct: ranked[0].returnPct } : null,
    topLoser: ranked.length ? { symbol: ranked.at(-1).symbol, unrealizedPnl: ranked.at(-1).unrealizedPnl, returnPct: ranked.at(-1).returnPct } : null,
    positions: rows
  };
}

function botScopeMetrics({ scope, sleeveId, name, capital, equity, positions, trades }) {
  const startCapital = Number(capital);
  const currentEquity = Number(equity);
  if (!finitePositive(startCapital) || !Number.isFinite(currentEquity)) return null;
  const pnl = currentEquity - startCapital;
  const symbols = [...new Set((Array.isArray(positions) ? positions : []).map(item => item?.symbol).filter(Boolean))];
  return {
    scope,
    sleeveId: sleeveId || null,
    name: name || (scope === "total" ? "Tüm kovalar" : "Seçili kova"),
    capital: cents(startCapital),
    equity: cents(currentEquity),
    pnl: cents(pnl),
    returnPct: pctRound((pnl / startCapital) * 100),
    openPositions: Array.isArray(positions) ? positions.length : 0,
    completedTrades: completedTradeCount(trades),
    symbols
  };
}

function sleeveMetrics(sleeve) {
  if (!sleeve) return null;
  return botScopeMetrics({
    scope: "sleeve",
    sleeveId: sleeve.id,
    name: sleeve.name,
    capital: sleeve.capital,
    equity: sleeve.equity,
    positions: sleeve.positions,
    trades: sleeve.trades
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
  return botScopeMetrics({
    scope: "total",
    sleeveId: null,
    name: "Tüm kovalar",
    capital,
    equity,
    positions,
    trades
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

function emptyComparison({ reason, freshness, tryNote, sleeve, total }) {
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
    portfolio: null,
    vsSleeve: null,
    vsTotal: null
  };
}

export function compareBotToPortfolio({
  sleeves = [],
  activeSleeveId = null,
  combined = null,
  portfolio = null,
  now = Date.now()
} = {}) {
  const list = Array.isArray(sleeves) ? sleeves : [];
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
      total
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
      total
    });
  }

  const metrics = portfolioMetrics(usd);
  if (!metrics) {
    return emptyComparison({
      reason: PORTFOLIO_COMPARISON_REASONS.missingCost,
      freshness,
      tryNote,
      sleeve,
      total
    });
  }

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
    sleeve,
    total,
    portfolio: metrics,
    vsSleeve: vsPortfolio(sleeve, metrics, sleeve?.name ? `Bot (${sleeve.name})` : "Bot"),
    vsTotal: vsPortfolio(total, metrics, "Bot (tüm kovalar)")
  };
}
