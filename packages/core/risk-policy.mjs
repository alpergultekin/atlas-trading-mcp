import { readResearchFile, writeResearchFile } from "./research-schedule.mjs";

export const RISK_POLICY_FILE = "risk-policy.json";
export const SYMBOL_PATTERN = /^[A-Z][A-Z0-9.-]{0,11}$/;

export const CONVICTION_WEIGHT_KEYS = Object.freeze([
  "trend",
  "relativeStrength",
  "rvol",
  "consolidation",
  "liquidityVolatility",
  "fundamentals",
  "newsSocial"
]);

export const DEFAULT_CONVICTION_WEIGHTS = Object.freeze({
  trend: 20,
  relativeStrength: 20,
  rvol: 15,
  consolidation: 15,
  liquidityVolatility: 10,
  fundamentals: 10,
  newsSocial: 10
});

export const DEFAULT_RISK_POLICY = Object.freeze({
  capital: 100,
  maxOrderValue: 100,
  maxDailyLossPercent: 3,
  stopLossPercent: 3,
  maxOpenPositions: 1,
  maxTotalExposurePercent: 100,
  maxDrawdownPercent: 10,
  maxTradesPerDay: 5,
  allowedSymbols: Object.freeze([]),
  killSwitch: false,
  maxConsecutiveLosses: 3,
  blockEntriesInRiskOff: false,
  minConvictionScore: 65,
  convictionStopLossPct: 14,
  maxConcurrentPositions: 1,
  riskPerTradePct: 1,
  convictionWeights: DEFAULT_CONVICTION_WEIGHTS,
  nightlyResearchEnabled: false,
  convictionEnabled: true,
  extendedHoursEnabled: true,
  liveGuardrails: Object.freeze({
    maxLiveOrderValue: 10,
    maxLiveOrdersPerDay: 3,
    maxSlippagePercent: 0.5,
    requireDomCalibration: true,
    feePerOrderUsd: 1.5
  })
});

export const DEFAULT_LIVE_GUARDRAILS = DEFAULT_RISK_POLICY.liveGuardrails;

export const EXECUTION_MODES = Object.freeze(["paper", "browser_dry_run", "browser_live"]);

export function isConvictionEnabled(policy) {
  if (!policy || typeof policy !== "object") return true;
  if (policy.convictionEnabled === undefined || policy.convictionEnabled === null) return true;
  return policy.convictionEnabled === true;
}

export function isExtendedHoursEnabled(policy) {
  if (!policy || typeof policy !== "object") return true;
  if (policy.extendedHoursEnabled === undefined || policy.extendedHoursEnabled === null) return true;
  return policy.extendedHoursEnabled === true;
}

const PERCENT_FIELDS = [
  ["maxDailyLossPercent", "Günlük zarar limiti"],
  ["stopLossPercent", "Stop-loss"],
  ["maxTotalExposurePercent", "Toplam maruziyet limiti"],
  ["maxDrawdownPercent", "Azami düşüş limiti"]
];

function finiteNumber(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return Number(value);
}

function requirePositive(name, value, label) {
  if (!Number.isFinite(value) || value <= 0 || value > Number.MAX_SAFE_INTEGER) {
    throw new Error(`${label} pozitif ve sonlu bir sayı olmalıdır`);
  }
  return value;
}

function requirePercent(value, label, { allowZero = false } = {}) {
  if (!Number.isFinite(value) || value > 100 || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(`${label} ${allowZero ? "0 ile 100" : "0'dan büyük ve en fazla 100"} arasında olmalıdır`);
  }
  return value;
}

function requirePositiveInt(value, label, max) {
  if (!Number.isInteger(value) || value <= 0 || value > max) {
    throw new Error(`${label} 1 ile ${max} arasında bir tam sayı olmalıdır`);
  }
  return value;
}

export function normalizeConvictionWeights(value, fallback = DEFAULT_CONVICTION_WEIGHTS) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : fallback;
  const weights = {};
  for (const key of CONVICTION_WEIGHT_KEYS) {
    const amount = finiteNumber(source[key], fallback[key] ?? DEFAULT_CONVICTION_WEIGHTS[key]);
    if (!Number.isFinite(amount) || amount < 0 || amount > 100) {
      throw new Error("Conviction ağırlıkları 0 ile 100 arasında olmalıdır");
    }
    weights[key] = amount;
  }
  const total = CONVICTION_WEIGHT_KEYS.reduce((sum, key) => sum + weights[key], 0);
  if (!(total > 0)) throw new Error("Conviction ağırlıkları toplamı sıfır olamaz");
  return weights;
}

export function convictionWeightShares(weights = DEFAULT_CONVICTION_WEIGHTS) {
  const normalized = normalizeConvictionWeights(weights);
  const total = CONVICTION_WEIGHT_KEYS.reduce((sum, key) => sum + normalized[key], 0);
  return Object.fromEntries(CONVICTION_WEIGHT_KEYS.map(key => [key, normalized[key] / total]));
}

export function normalizeLiveGuardrails(value, fallback = DEFAULT_LIVE_GUARDRAILS) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const base = fallback && typeof fallback === "object" ? fallback : DEFAULT_LIVE_GUARDRAILS;
  const maxLiveOrderValue = finiteNumber(source.maxLiveOrderValue, base.maxLiveOrderValue ?? 10);
  const maxLiveOrdersPerDay = finiteNumber(source.maxLiveOrdersPerDay, base.maxLiveOrdersPerDay ?? 3);
  const maxSlippagePercent = finiteNumber(source.maxSlippagePercent, base.maxSlippagePercent ?? 0.5);
  const requireDomCalibration = source.requireDomCalibration === undefined
    ? (typeof base.requireDomCalibration === "boolean" ? base.requireDomCalibration : true)
    : source.requireDomCalibration;
  const feePerOrderUsd = finiteNumber(source.feePerOrderUsd, base.feePerOrderUsd ?? 1.5);
  if (!Number.isFinite(feePerOrderUsd) || feePerOrderUsd < 0 || feePerOrderUsd > 100) {
    throw new Error("Emir başı işlem ücreti 0 ile 100 USD arasında olmalıdır");
  }
  if (!Number.isFinite(maxLiveOrderValue) || maxLiveOrderValue < 1 || maxLiveOrderValue > 5000) {
    throw new Error("Maks. canlı emir 1 ile 5000 USD arasında olmalıdır");
  }
  if (!Number.isInteger(maxLiveOrdersPerDay) || maxLiveOrdersPerDay < 1 || maxLiveOrdersPerDay > 50) {
    throw new Error("Günlük maks. canlı emir 1 ile 50 arasında bir tam sayı olmalıdır");
  }
  if (!Number.isFinite(maxSlippagePercent) || maxSlippagePercent < 0.1 || maxSlippagePercent > 5) {
    throw new Error("Maks. fiyat sapması %0.1 ile %5 arasında olmalıdır");
  }
  if (typeof requireDomCalibration !== "boolean") {
    throw new Error("DOM kalibrasyon zorunluluğu yalnızca açık veya kapalı olabilir");
  }
  return { maxLiveOrderValue, maxLiveOrdersPerDay, maxSlippagePercent, requireDomCalibration, feePerOrderUsd };
}

export function normalizeExecutionMode(value, fallback = "paper") {
  if (value === undefined || value === null || value === "") return EXECUTION_MODES.includes(fallback) ? fallback : "paper";
  if (!EXECUTION_MODES.includes(value)) throw new Error("Yürütme modu Paper, Tarayıcı Dry-Run veya Tarayıcı Canlı olmalıdır");
  return value;
}

export function normalizeAllowedSymbols(value) {
  if (value == null) return [];
  if (!Array.isArray(value)) throw new Error("İzinli semboller bir liste olmalıdır");
  if (value.length > 250) throw new Error("İzinli sembol listesi en fazla 250 kayıt olabilir");
  const symbols = [];
  for (const item of value) {
    const symbol = String(item || "").trim().toUpperCase();
    if (!SYMBOL_PATTERN.test(symbol)) throw new Error(`Geçersiz sembol: ${String(item).slice(0, 24)}`);
    if (!symbols.includes(symbol)) symbols.push(symbol);
  }
  return symbols;
}

export function normalizeRiskPolicy(value = {}, { partial = false, current = DEFAULT_RISK_POLICY } = {}) {
  const source = value && typeof value === "object" ? value : {};
  const base = partial ? { ...DEFAULT_RISK_POLICY, ...current } : DEFAULT_RISK_POLICY;
  const policy = {
    capital: finiteNumber(source.capital, base.capital),
    maxOrderValue: finiteNumber(source.maxOrderValue, base.maxOrderValue),
    maxDailyLossPercent: finiteNumber(source.maxDailyLossPercent, base.maxDailyLossPercent),
    stopLossPercent: finiteNumber(source.stopLossPercent, base.stopLossPercent),
    maxOpenPositions: finiteNumber(source.maxOpenPositions, base.maxOpenPositions),
    maxTotalExposurePercent: finiteNumber(source.maxTotalExposurePercent, base.maxTotalExposurePercent),
    maxDrawdownPercent: finiteNumber(source.maxDrawdownPercent, base.maxDrawdownPercent),
    maxTradesPerDay: finiteNumber(source.maxTradesPerDay, base.maxTradesPerDay),
    allowedSymbols: source.allowedSymbols === undefined ? [...(base.allowedSymbols || [])] : normalizeAllowedSymbols(source.allowedSymbols),
    killSwitch: source.killSwitch === undefined ? Boolean(base.killSwitch) : source.killSwitch,
    maxConsecutiveLosses: finiteNumber(source.maxConsecutiveLosses, base.maxConsecutiveLosses ?? 3),
    blockEntriesInRiskOff: source.blockEntriesInRiskOff === undefined ? Boolean(base.blockEntriesInRiskOff) : source.blockEntriesInRiskOff,
    minConvictionScore: finiteNumber(source.minConvictionScore, base.minConvictionScore ?? 65),
    convictionStopLossPct: finiteNumber(source.convictionStopLossPct, base.convictionStopLossPct ?? 14),
    maxConcurrentPositions: finiteNumber(source.maxConcurrentPositions, base.maxConcurrentPositions ?? 1),
    riskPerTradePct: finiteNumber(source.riskPerTradePct, base.riskPerTradePct ?? 1),
    convictionWeights: normalizeConvictionWeights(
      source.convictionWeights === undefined ? (base.convictionWeights || DEFAULT_CONVICTION_WEIGHTS) : source.convictionWeights,
      base.convictionWeights || DEFAULT_CONVICTION_WEIGHTS
    ),
    nightlyResearchEnabled: source.nightlyResearchEnabled === undefined ? Boolean(base.nightlyResearchEnabled) : source.nightlyResearchEnabled,
    convictionEnabled: source.convictionEnabled === undefined
      ? (typeof base.convictionEnabled === "boolean" ? base.convictionEnabled : true)
      : source.convictionEnabled,
    extendedHoursEnabled: source.extendedHoursEnabled === undefined
      ? (typeof base.extendedHoursEnabled === "boolean" ? base.extendedHoursEnabled : true)
      : source.extendedHoursEnabled,
    liveGuardrails: normalizeLiveGuardrails(
      source.liveGuardrails === undefined ? (base.liveGuardrails || DEFAULT_LIVE_GUARDRAILS) : source.liveGuardrails,
      base.liveGuardrails || DEFAULT_LIVE_GUARDRAILS
    )
  };

  requirePositive("capital", policy.capital, "Sermaye");
  requirePositive("maxOrderValue", policy.maxOrderValue, "Emir üst sınırı");
  if (policy.maxOrderValue > policy.capital) throw new Error("Emir üst sınırı sermayeden büyük olamaz");
  for (const [field, label] of PERCENT_FIELDS) requirePercent(policy[field], label);
  requirePositiveInt(policy.maxOpenPositions, "Azami açık pozisyon", 50);
  requirePositiveInt(policy.maxTradesPerDay, "Günlük azami işlem", 200);
  if (typeof policy.killSwitch !== "boolean") throw new Error("Kill Switch yalnızca açık veya kapalı olabilir");
  requirePositiveInt(policy.maxConsecutiveLosses, "Ardışık zarar freni", 20);
  if (typeof policy.blockEntriesInRiskOff !== "boolean") throw new Error("Risk-off giriş engeli yalnızca açık veya kapalı olabilir");
  if (!Number.isFinite(policy.minConvictionScore) || policy.minConvictionScore < 0 || policy.minConvictionScore > 100) {
    throw new Error("Minimum skor eşiği 0 ile 100 arasında olmalıdır");
  }
  requirePositiveInt(policy.maxConcurrentPositions, "Maksimum açık pozisyon", 10);
  requirePercent(policy.convictionStopLossPct, "Conviction stop-loss");
  requirePercent(policy.riskPerTradePct, "İşlem başı risk");
  policy.convictionWeights = normalizeConvictionWeights(policy.convictionWeights);
  if (typeof policy.nightlyResearchEnabled !== "boolean") throw new Error("Sabah özeti yalnızca açık veya kapalı olabilir");
  if (typeof policy.convictionEnabled !== "boolean") throw new Error("Conviction katmanı yalnızca açık veya kapalı olabilir");
  if (typeof policy.extendedHoursEnabled !== "boolean") throw new Error("Uzatılmış saatler yalnızca açık veya kapalı olabilir");
  policy.liveGuardrails = normalizeLiveGuardrails(policy.liveGuardrails);
  policy.allowedSymbols = normalizeAllowedSymbols(policy.allowedSymbols);
  return policy;
}

export async function loadRiskPolicy(reader = readResearchFile) {
  const saved = await reader(RISK_POLICY_FILE, null);
  if (!saved) return normalizeRiskPolicy();
  try {
    return normalizeRiskPolicy(saved);
  } catch {
    return normalizeRiskPolicy();
  }
}

export async function saveRiskPolicy(policy, writer = writeResearchFile) {
  const normalized = normalizeRiskPolicy(policy);
  await writer(RISK_POLICY_FILE, { schema: "atlas.risk-policy.v1", ...normalized, updatedAt: new Date().toISOString() });
  return normalized;
}

export function publicRiskPolicy(policy) {
  const normalized = normalizeRiskPolicy(policy);
  return {
    ...normalized,
    allowedSymbols: [...normalized.allowedSymbols],
    convictionWeights: { ...normalized.convictionWeights },
    liveGuardrails: { ...normalized.liveGuardrails }
  };
}
