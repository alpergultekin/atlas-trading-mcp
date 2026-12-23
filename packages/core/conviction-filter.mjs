import { atr } from "./modes/daily-metrics.mjs";
import {
  CONVICTION_WEIGHT_KEYS,
  DEFAULT_CONVICTION_WEIGHTS,
  convictionWeightShares,
  isConvictionEnabled,
  normalizeConvictionWeights
} from "./risk-policy.mjs";

const MIN_HISTORY_BARS = 50;
const EQUITY_MODES = new Set(["swing", "breakout", "sector", "trend_following"]);
const RVOL_CONFIRM = 1.2;
const RVOL_FLOOR = 1.0;
const NEUTRAL_COMPONENT = 50;
const ATR_STOP_MULT = 1.5;

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;

function finiteScore(value, fallback = 65) {
  return Number.isFinite(value) ? value : fallback;
}

function historyLength(histories, symbol) {
  const bars = histories?.[symbol];
  return Array.isArray(bars) ? bars.length : 0;
}

function check(id, label, passed, detail) {
  return { id, label, passed: Boolean(passed), detail: String(detail || "") };
}

function numericScore(value) {
  if (!Number.isFinite(value)) return null;
  if (value >= 0 && value <= 1) return value * 100;
  return clamp(value, 0, 100);
}

function structuredScore(source, keys) {
  if (!source || typeof source !== "object") return null;
  for (const key of keys) {
    const scored = numericScore(source[key]);
    if (scored != null) return scored;
  }
  return null;
}

export function scoreConvictionComponents({ candidate = {}, histories = {}, context = {} } = {}) {
  const metrics = candidate.metrics && typeof candidate.metrics === "object" ? candidate.metrics : {};
  const warnings = [];
  const components = {};
  const availability = {};

  if (metrics.trendAligned === true) {
    components.trend = 100;
    availability.trend = "live";
  } else if (Number.isFinite(metrics.price) && Number.isFinite(metrics.sma50) && metrics.price > metrics.sma50) {
    components.trend = 55;
    availability.trend = "live";
  } else if (metrics.trendAligned === false || Number.isFinite(metrics.sma50)) {
    components.trend = 20;
    availability.trend = "live";
  } else {
    components.trend = NEUTRAL_COMPONENT;
    availability.trend = "unavailable";
    warnings.push("Trend verisi yok · nötr/unavailable kabul edildi");
  }

  if (Number.isFinite(metrics.relativeStrength)) {
    components.relativeStrength = clamp((metrics.relativeStrength + 8) / 20, 0, 1) * 100;
    availability.relativeStrength = "live";
  } else {
    components.relativeStrength = NEUTRAL_COMPONENT;
    availability.relativeStrength = "unavailable";
    warnings.push("Göreli güç verisi yok · nötr/unavailable kabul edildi");
  }

  if (Number.isFinite(metrics.rvol)) {
    // RVOL 1.0 is average participation and maps to a neutral 50; confirmation starts near 1.2.
    components.rvol = clamp(50 + (metrics.rvol - 1) * 35, 0, 100);
    availability.rvol = "live";
  } else {
    components.rvol = NEUTRAL_COMPONENT;
    availability.rvol = "unavailable";
    warnings.push("Hacim serisi yok · RVOL nötr/unavailable kabul edildi");
  }

  if (Number.isFinite(metrics.tightness)) {
    components.consolidation = clamp((1.15 - metrics.tightness) / 0.7, 0, 1) * 100;
    availability.consolidation = "live";
  } else {
    components.consolidation = NEUTRAL_COMPONENT;
    availability.consolidation = "unavailable";
    warnings.push("Sıkışma/konsolidasyon verisi yok · nötr/unavailable kabul edildi");
  }

  const bars = Array.isArray(histories[candidate.symbol]) ? histories[candidate.symbol] : [];
  const volumes = bars.map(bar => bar?.volume).filter(value => Number.isFinite(value) && value >= 0);
  const price = Number.isFinite(metrics.price) ? metrics.price : bars.at(-1)?.close;
  const atrValue = atr(bars, 14);
  if (volumes.length >= 21 && Number.isFinite(price) && price > 0) {
    const lastVolume = volumes.at(-1);
    const liquidity = lastVolume > 0 ? 80 : 25;
    const atrPct = Number.isFinite(atrValue) ? atrValue / price * 100 : null;
    const volPenalty = Number.isFinite(atrPct) && atrPct >= 8 ? 25 : Number.isFinite(atrPct) && atrPct >= 5 ? 10 : 0;
    components.liquidityVolatility = clamp(liquidity - volPenalty, 0, 100);
    availability.liquidityVolatility = "live";
  } else {
    components.liquidityVolatility = NEUTRAL_COMPONENT;
    availability.liquidityVolatility = "unavailable";
    warnings.push("Likidite/volatilite verisi yok · nötr/unavailable kabul edildi");
  }

  const fundamentalScore = structuredScore(candidate.fundamentals, ["score", "conviction", "quality"])
    ?? structuredScore(context.fundamentals?.[candidate.symbol] || context.fundamentals, ["score", "conviction", "quality"]);
  if (fundamentalScore != null) {
    components.fundamentals = fundamentalScore;
    availability.fundamentals = "live";
  } else {
    components.fundamentals = NEUTRAL_COMPONENT;
    availability.fundamentals = "unavailable";
    warnings.push("Temel veri yerel Atlas kaydında yok · nötr/unavailable, uydurma yok");
  }

  const newsScore = structuredScore(candidate.newsSocial, ["score", "sentiment", "newsScore"])
    ?? structuredScore(candidate.news, ["score", "sentiment"])
    ?? structuredScore(context.newsSocial?.[candidate.symbol] || context.newsSocial, ["score", "sentiment", "newsScore"]);
  if (newsScore != null) {
    components.newsSocial = newsScore;
    availability.newsSocial = "live";
  } else {
    components.newsSocial = NEUTRAL_COMPONENT;
    availability.newsSocial = "unavailable";
    warnings.push("Haber/sosyal veri yerel Atlas kaydında yok · nötr/unavailable, uydurma yok");
  }

  return { components, availability, warnings, atr: atrValue };
}

export function weightedConvictionScore(components, weights = DEFAULT_CONVICTION_WEIGHTS) {
  const shares = convictionWeightShares(weights);
  const total = CONVICTION_WEIGHT_KEYS.reduce((sum, key) => {
    const component = Number.isFinite(components?.[key]) ? components[key] : NEUTRAL_COMPONENT;
    return sum + component * shares[key];
  }, 0);
  return Math.round(clamp(total, 0, 100));
}

export function convictionStopPrice({ price, atr: atrValue, policy = {}, atrStop = null } = {}) {
  if (!(price > 0)) return null;
  const pct = Number.isFinite(policy.convictionStopLossPct) ? policy.convictionStopLossPct : 14;
  const pctStop = price * (1 - pct / 100);
  const computedAtrStop = Number.isFinite(atrStop) && atrStop > 0 && atrStop < price
    ? atrStop
    : (Number.isFinite(atrValue) && atrValue > 0 ? price - ATR_STOP_MULT * atrValue : null);
  if (Number.isFinite(computedAtrStop) && computedAtrStop > 0 && computedAtrStop < price) {
    return round(Math.max(pctStop, computedAtrStop), 4);
  }
  return round(pctStop, 4);
}

function rvolCheck(candidate) {
  const rvol = candidate?.metrics?.rvol;
  if (rvol == null || !Number.isFinite(rvol)) {
    return check(
      "volume",
      "Hacim / RVOL onayı",
      true,
      "Hacim serisi yok · RVOL nötr kabul edildi, ölümcül değil"
    );
  }
  if (rvol >= RVOL_CONFIRM) {
    return check("volume", "Hacim / RVOL onayı", true, `RVOL ${rvol} teyit etti`);
  }
  if (rvol >= RVOL_FLOOR) {
    return check("volume", "Hacim / RVOL onayı", true, `RVOL ${rvol} ortalama civarında · ölümcül değil`);
  }
  return check("volume", "Hacim / RVOL onayı", false, `RVOL ${rvol} zayıf · hacim onayı yok`);
}

function trendCheck(candidate, mode) {
  const trendAligned = Boolean(candidate?.metrics?.trendAligned);
  const stage = candidate?.stage;
  const price = candidate?.metrics?.price;
  const sma50 = candidate?.metrics?.sma50;
  const breakoutDistance = candidate?.metrics?.breakoutDistancePct;
  let setup = trendAligned || stage === "setup" || stage === "ready";
  if (mode === "breakout") {
    setup = setup || (Number.isFinite(breakoutDistance) && breakoutDistance <= 2);
  }
  if (mode === "sector") {
    setup = setup || (Number.isFinite(price) && Number.isFinite(sma50) && price > sma50);
  }
  if (setup) {
    return check(
      "trend",
      "Trend & yapı uyumu",
      true,
      trendAligned ? "SMA20/SMA50 trend hizası var" : "Mod kurulumu geçerli"
    );
  }
  return check("trend", "Trend & yapı uyumu", false, "Trend hizası veya geçerli mod kurulumu yok");
}

function regimeCheck(regime, policy) {
  const block = Boolean(policy?.blockEntriesInRiskOff);
  if (regime === "risk_off" && block) {
    return check("regime", "Piyasa rejimi uyumu", false, "Piyasa rejimi risk-off · yeni giriş kapalı");
  }
  if (regime === "risk_off") {
    return check("regime", "Piyasa rejimi uyumu", true, "Piyasa rejimi risk-off olarak işaretlendi · giriş engeli kapalı");
  }
  if (regime === "risk_on") {
    return check("regime", "Piyasa rejimi uyumu", true, "Piyasa rejimi risk-on");
  }
  return check("regime", "Piyasa rejimi uyumu", true, "Piyasa rejimi nötr");
}

export function isEquityConvictionMode(mode) {
  return EQUITY_MODES.has(mode);
}

export function evaluateCandidateConviction({
  candidate,
  histories = {},
  dataFresh = false,
  regime = "neutral",
  policy = {},
  mode = "swing",
  context = {}
} = {}) {
  const minConvictionScore = finiteScore(policy?.minConvictionScore, 65);
  const weights = normalizeConvictionWeights(policy?.convictionWeights || DEFAULT_CONVICTION_WEIGHTS);
  const scored = scoreConvictionComponents({ candidate, histories, context });
  const score = weightedConvictionScore(scored.components, weights);
  const bars = historyLength(histories, candidate?.symbol);
  const dataOk = Boolean(dataFresh) && bars >= MIN_HISTORY_BARS && candidate?.stage !== "insufficient";
  const dataDetail = !dataFresh
    ? "Kotasyon taze değil"
    : bars < MIN_HISTORY_BARS || candidate?.stage === "insufficient"
      ? `Yetersiz geçmiş · ${bars} mum (en az ${MIN_HISTORY_BARS})`
      : `Veri taze · ${bars} mum yeterli`;
  const scoreOk = score >= minConvictionScore;
  const price = candidate?.metrics?.price;
  const stopLoss = convictionStopPrice({
    price,
    atr: scored.atr,
    policy,
    atrStop: candidate?.stopLoss ?? candidate?.metrics?.atrStop
  });
  const checks = [
    check("data", "Veri ve geçmiş yeterliliği", dataOk, dataDetail),
    check(
      "score",
      "Skor eşiği",
      scoreOk,
      scoreOk ? `Skor ${score} ≥ ${minConvictionScore}` : `Skor eşiği altında (${score} < ${minConvictionScore})`
    ),
    trendCheck(candidate, mode),
    rvolCheck(candidate),
    regimeCheck(regime, policy),
    check(
      "fundamentals",
      "Temel veri",
      true,
      scored.availability.fundamentals === "live"
        ? `Temel skor ${round(scored.components.fundamentals, 1)} canlı veriden`
        : "Temel veri yok · nötr/unavailable, uydurma yok"
    ),
    check(
      "newsSocial",
      "Haber / sosyal",
      true,
      scored.availability.newsSocial === "live"
        ? `Haber/sosyal skor ${round(scored.components.newsSocial, 1)} canlı veriden`
        : "Haber/sosyal veri yok · nötr/unavailable, uydurma yok"
    )
  ];
  const failed = checks.filter(item => !item.passed);
  return {
    symbol: candidate?.symbol || null,
    score,
    screenerScore: Number.isFinite(candidate?.score) ? candidate.score : null,
    components: scored.components,
    availability: scored.availability,
    warnings: scored.warnings,
    stopLoss,
    passed: failed.length === 0,
    passedCount: checks.filter(item => item.passed).length,
    totalFilters: checks.length,
    checks,
    rejectedReasons: failed.map(item => `${candidate?.symbol || "Aday"} · ${item.detail}`)
  };
}

export function applyConvictionFilter({
  candidates = [],
  histories = {},
  dataFresh = false,
  regime = "neutral",
  policy = {},
  positions = [],
  mode = "swing",
  context = {}
} = {}) {
  const minConvictionScore = finiteScore(policy?.minConvictionScore, 65);
  const maxConcurrentPositions = Number.isInteger(policy?.maxConcurrentPositions) ? policy.maxConcurrentPositions : 1;
  const convictionStopLossPct = Number.isFinite(policy?.convictionStopLossPct) ? policy.convictionStopLossPct : 14;
  const riskPerTradePct = Number.isFinite(policy?.riskPerTradePct) ? policy.riskPerTradePct : 1;
  const weights = normalizeConvictionWeights(policy?.convictionWeights || DEFAULT_CONVICTION_WEIGHTS);
  const openPositions = Array.isArray(positions) ? positions.length : 0;
  const slots = Math.max(0, maxConcurrentPositions - openPositions);
  const evaluated = (Array.isArray(candidates) ? candidates : []).map(candidate =>
    evaluateCandidateConviction({ candidate, histories, dataFresh, regime, policy, mode, context })
  );
  const passing = evaluated
    .filter(item => item.passed)
    .sort((a, b) => b.score - a.score || String(a.symbol).localeCompare(String(b.symbol)));
  const selected = passing.slice(0, slots);
  const selectedSymbols = selected.map(item => item.symbol).filter(Boolean);
  const focus = selected[0] || evaluated[0] || null;
  const rejectedReasons = [];
  if (slots <= 0) rejectedReasons.push(`Eşzamanlı pozisyon limiti dolu (${openPositions}/${maxConcurrentPositions})`);
  for (const item of evaluated) {
    if (!item.passed) rejectedReasons.push(...item.rejectedReasons);
  }
  if (passing.length && slots > 0 && !selected.length) {
    rejectedReasons.push("Pozisyon slotu kalmadığı için aday seçilmedi");
  }
  const uniqueReasons = [...new Set(rejectedReasons)].slice(0, 12);
  const passedFilters = focus ? focus.passedCount : 0;
  const totalFilters = focus ? focus.totalFilters : 7;
  const verdict = selectedSymbols.length
    ? `Conviction geçti · ${selectedSymbols[0]} seçildi · skor ${focus.score} · ${passedFilters}/${totalFilters} filtre`
    : uniqueReasons[0] || "Conviction filtresi aday seçmedi";

  return {
    enabled: true,
    passed: selectedSymbols.length > 0,
    passedCount: passing.length,
    passedFilters,
    totalFilters,
    minConvictionScore,
    convictionStopLossPct,
    riskPerTradePct,
    convictionWeights: weights,
    maxConcurrentPositions,
    openPositions,
    slots,
    selectedSymbol: selectedSymbols[0] || null,
    selectedSymbols,
    selectedScore: focus?.score ?? null,
    stopLoss: focus?.stopLoss ?? null,
    checks: focus?.checks || [],
    warnings: focus?.warnings || [],
    components: focus?.components || null,
    availability: focus?.availability || null,
    rejectedReasons: uniqueReasons,
    verdict,
    evaluated: evaluated.map(item => ({
      symbol: item.symbol,
      score: item.score,
      passed: item.passed,
      passedCount: item.passedCount,
      stopLoss: item.stopLoss,
      warnings: item.warnings,
      checks: item.checks
    }))
  };
}

export const CONVICTION_BYPASSED_VERDICT = "Conviction kapalı — modlar kendi orijinal kurallarıyla bağımsız çalışıyor.";

export function bypassedConvictionSummary({ policy, openPositions } = {}) {
  return publicConvictionSummary({
    enabled: false,
    passed: true,
    passedFilters: 0,
    passedCount: 0,
    totalFilters: 7,
    selectedSymbol: null,
    selectedScore: null,
    stopLoss: null,
    checks: [{
      id: "convictionEnabled",
      label: "Conviction katmanı",
      passed: true,
      detail: CONVICTION_BYPASSED_VERDICT
    }],
    warnings: [],
    rejectedReasons: [],
    verdict: CONVICTION_BYPASSED_VERDICT
  }, { policy, openPositions });
}

export function publicConvictionSummary(conviction, { policy, openPositions } = {}) {
  const source = conviction && typeof conviction === "object" ? conviction : {};
  const enabled = isConvictionEnabled(policy) && (source.enabled === undefined || source.enabled !== false);
  return {
    enabled,
    minConvictionScore: Number.isFinite(source.minConvictionScore) ? source.minConvictionScore : finiteScore(policy?.minConvictionScore, 65),
    convictionStopLossPct: Number.isFinite(source.convictionStopLossPct) ? source.convictionStopLossPct : (Number.isFinite(policy?.convictionStopLossPct) ? policy.convictionStopLossPct : 14),
    riskPerTradePct: Number.isFinite(source.riskPerTradePct) ? source.riskPerTradePct : (Number.isFinite(policy?.riskPerTradePct) ? policy.riskPerTradePct : 1),
    convictionWeights: source.convictionWeights && typeof source.convictionWeights === "object"
      ? { ...source.convictionWeights }
      : { ...(policy?.convictionWeights || DEFAULT_CONVICTION_WEIGHTS) },
    passedFilters: Number.isFinite(source.passedFilters) ? source.passedFilters : (Number.isFinite(source.passedCount) ? source.passedCount : 0),
    passedCount: Number.isFinite(source.passedCount) ? source.passedCount : 0,
    totalFilters: Number.isFinite(source.totalFilters) ? source.totalFilters : 7,
    openPositions: Number.isFinite(openPositions) ? openPositions : (Number.isFinite(source.openPositions) ? source.openPositions : 0),
    maxConcurrentPositions: Number.isInteger(source.maxConcurrentPositions)
      ? source.maxConcurrentPositions
      : (Number.isInteger(policy?.maxConcurrentPositions) ? policy.maxConcurrentPositions : 1),
    selectedSymbol: typeof source.selectedSymbol === "string" ? source.selectedSymbol : null,
    selectedScore: Number.isFinite(source.selectedScore) ? source.selectedScore : null,
    stopLoss: Number.isFinite(source.stopLoss) ? source.stopLoss : null,
    checks: Array.isArray(source.checks) ? source.checks : [],
    warnings: Array.isArray(source.warnings) ? source.warnings : [],
    components: source.components && typeof source.components === "object" ? source.components : null,
    availability: source.availability && typeof source.availability === "object" ? source.availability : null,
    passed: Boolean(source.passed),
    rejectedReasons: Array.isArray(source.rejectedReasons) ? source.rejectedReasons : [],
    verdict: typeof source.verdict === "string"
      ? source.verdict
      : (enabled ? null : CONVICTION_BYPASSED_VERDICT)
  };
}
