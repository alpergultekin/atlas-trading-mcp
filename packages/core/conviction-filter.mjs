const MIN_HISTORY_BARS = 50;
const EQUITY_MODES = new Set(["swing", "breakout", "sector"]);
const RVOL_CONFIRM = 1.2;
const RVOL_FLOOR = 1.0;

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
  mode = "swing"
} = {}) {
  const minConvictionScore = finiteScore(policy?.minConvictionScore, 65);
  const bars = historyLength(histories, candidate?.symbol);
  const dataOk = Boolean(dataFresh) && bars >= MIN_HISTORY_BARS && candidate?.stage !== "insufficient";
  const dataDetail = !dataFresh
    ? "Atlas kotasyonu taze değil"
    : bars < MIN_HISTORY_BARS || candidate?.stage === "insufficient"
      ? `Yetersiz geçmiş · ${bars} mum (en az ${MIN_HISTORY_BARS})`
      : `Veri taze · ${bars} mum yeterli`;
  const score = Number.isFinite(candidate?.score) ? candidate.score : 0;
  const scoreOk = score >= minConvictionScore;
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
    regimeCheck(regime, policy)
  ];
  const failed = checks.filter(item => !item.passed);
  return {
    symbol: candidate?.symbol || null,
    score,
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
  mode = "swing"
} = {}) {
  const minConvictionScore = finiteScore(policy?.minConvictionScore, 65);
  const maxConcurrentPositions = Number.isInteger(policy?.maxConcurrentPositions) ? policy.maxConcurrentPositions : 1;
  const openPositions = Array.isArray(positions) ? positions.length : 0;
  const slots = Math.max(0, maxConcurrentPositions - openPositions);
  const evaluated = (Array.isArray(candidates) ? candidates : []).map(candidate =>
    evaluateCandidateConviction({ candidate, histories, dataFresh, regime, policy, mode })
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
  const verdict = selectedSymbols.length
    ? `Conviction geçti · ${selectedSymbols[0]} seçildi · ${passedFilters}/5 filtre`
    : uniqueReasons[0] || "Conviction filtresi aday seçmedi";

  return {
    passed: selectedSymbols.length > 0,
    passedCount: passing.length,
    passedFilters,
    totalFilters: 5,
    minConvictionScore,
    maxConcurrentPositions,
    openPositions,
    slots,
    selectedSymbol: selectedSymbols[0] || null,
    selectedSymbols,
    checks: focus?.checks || [],
    rejectedReasons: uniqueReasons,
    verdict,
    evaluated: evaluated.map(item => ({
      symbol: item.symbol,
      score: item.score,
      passed: item.passed,
      passedCount: item.passedCount,
      checks: item.checks
    }))
  };
}

export function publicConvictionSummary(conviction, { policy, openPositions } = {}) {
  const source = conviction && typeof conviction === "object" ? conviction : {};
  return {
    minConvictionScore: Number.isFinite(source.minConvictionScore) ? source.minConvictionScore : finiteScore(policy?.minConvictionScore, 65),
    passedFilters: Number.isFinite(source.passedFilters) ? source.passedFilters : (Number.isFinite(source.passedCount) ? source.passedCount : 0),
    passedCount: Number.isFinite(source.passedCount) ? source.passedCount : 0,
    totalFilters: Number.isFinite(source.totalFilters) ? source.totalFilters : 5,
    openPositions: Number.isFinite(openPositions) ? openPositions : (Number.isFinite(source.openPositions) ? source.openPositions : 0),
    maxConcurrentPositions: Number.isInteger(source.maxConcurrentPositions)
      ? source.maxConcurrentPositions
      : (Number.isInteger(policy?.maxConcurrentPositions) ? policy.maxConcurrentPositions : 1),
    selectedSymbol: typeof source.selectedSymbol === "string" ? source.selectedSymbol : null,
    checks: Array.isArray(source.checks) ? source.checks : [],
    passed: Boolean(source.passed),
    rejectedReasons: Array.isArray(source.rejectedReasons) ? source.rejectedReasons : [],
    verdict: typeof source.verdict === "string" ? source.verdict : null
  };
}
