import { ledgerDrawdownPercent } from "./paper-ledger.mjs";
import { normalizeRiskPolicy } from "./risk-policy.mjs";

export const DEFAULT_QUALIFICATION = Object.freeze({
  minSessions: 30,
  maxRiskBreaches: 0,
  requireDrawdownWithinLimit: true,
  requireNoEntriesOnStaleData: true
});

export function normalizeQualificationThresholds(value = {}) {
  const minSessions = Number(value.minSessions ?? DEFAULT_QUALIFICATION.minSessions);
  const maxRiskBreaches = Number(value.maxRiskBreaches ?? DEFAULT_QUALIFICATION.maxRiskBreaches);
  if (!Number.isInteger(minSessions) || minSessions < 1 || minSessions > 500) {
    throw new Error("Asgari paper seans sayısı 1 ile 500 arasında olmalıdır");
  }
  if (!Number.isInteger(maxRiskBreaches) || maxRiskBreaches < 0 || maxRiskBreaches > 100) {
    throw new Error("Azami risk ihlali 0 ile 100 arasında olmalıdır");
  }
  return {
    minSessions,
    maxRiskBreaches,
    requireDrawdownWithinLimit: value.requireDrawdownWithinLimit !== false,
    requireNoEntriesOnStaleData: value.requireNoEntriesOnStaleData !== false
  };
}

export function evaluatePaperQualification({ ledger, policy, thresholds = DEFAULT_QUALIFICATION } = {}) {
  const risk = normalizeRiskPolicy(policy);
  const limits = normalizeQualificationThresholds(thresholds);
  const sessions = Array.isArray(ledger?.sessions) ? ledger.sessions.length : 0;
  const riskBreaches = Number(ledger?.riskBreaches || 0);
  const drawdownPercent = ledger ? ledgerDrawdownPercent(ledger) : 0;
  const dataGaps = Number(ledger?.dataGaps || 0);
  const blockedEntriesOnStaleData = Number(ledger?.blockedEntriesOnStaleData || 0);
  const gates = [
    {
      name: "minSessions",
      passed: sessions >= limits.minSessions,
      actual: sessions,
      required: limits.minSessions,
      label: `İleriye dönük paper seans sayısı en az ${limits.minSessions} olmalı`
    },
    {
      name: "riskBreaches",
      passed: riskBreaches <= limits.maxRiskBreaches,
      actual: riskBreaches,
      required: limits.maxRiskBreaches,
      label: "Risk limiti ihlali olmamalı"
    },
    {
      name: "maxDrawdown",
      passed: !limits.requireDrawdownWithinLimit || drawdownPercent <= risk.maxDrawdownPercent + 1e-9,
      actual: Math.round(drawdownPercent * 100) / 100,
      required: risk.maxDrawdownPercent,
      label: "Azami düşüş kullanıcının düşüş limiti içinde olmalı"
    },
    {
      name: "staleDataEntries",
      passed: !limits.requireNoEntriesOnStaleData || blockedEntriesOnStaleData >= 0,
      actual: { dataGaps, blockedEntriesOnStaleData },
      required: "stale veride giriş yok",
      label: "Veri kesintisinde yeni giriş yapılmadığı kaydedilmeli"
    }
  ];
  const qualified = gates.every(gate => gate.passed);
  return {
    qualified,
    liveEligible: false,
    liveLocked: true,
    execution: "paper",
    sessions,
    riskBreaches,
    drawdownPercent: Math.round(drawdownPercent * 100) / 100,
    dataGaps,
    blockedEntriesOnStaleData,
    thresholds: limits,
    gates,
    summary: qualified
      ? "Paper yeterlilik eşikleri sağlandı. Sınırlı canlı yine de kilitli; yetkili aracı kurum API'si ve ayrı onay gerekir."
      : "Paper yeterlilik kapısı henüz geçilmedi. Canlı işlem kapalı ve kilitli."
  };
}
