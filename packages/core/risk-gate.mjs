import { evaluateRisk } from "./evaluate-risk.mjs";
import { isConvictionEnabled, normalizeRiskPolicy } from "./risk-policy.mjs";

function detailFor(check, reasons) {
  if (check?.detail) return String(check.detail);
  if (check?.passed) return "Geçti";
  return reasons[0] || "Kontrol başarısız";
}

function metricOf(decision, key) {
  if (Number.isFinite(decision?.[key])) return decision[key];
  if (Number.isFinite(decision?.metrics?.[key])) return decision.metrics[key];
  return null;
}

function skepticalVetoReason(decision, policy, quotes) {
  const price = Number.isFinite(decision.price) ? decision.price : metricOf(decision, "price");
  const sma20 = metricOf(decision, "sma20");
  const breakoutDistancePct = metricOf(decision, "breakoutDistancePct");
  const relativeStrength = metricOf(decision, "relativeStrength");
  const rvol = metricOf(decision, "rvol");
  const score = Number(decision.score);
  const minScore = Number.isFinite(policy?.minConvictionScore) ? policy.minConvictionScore : 65;
  const nearThreshold = Number.isFinite(score) && score < minScore + 5;
  const stale = quotes?.stale === true || quotes?.connected === false || decision.dataFresh === false;

  if (Number.isFinite(price) && Number.isFinite(sma20) && sma20 > 0 && price > sma20 * 1.08) {
    return `Şüpheci veto: fiyat SMA20'nin %8 üzerine uzamış (${price.toFixed(2)} > ${(sma20 * 1.08).toFixed(2)})`;
  }
  if (Number.isFinite(breakoutDistancePct) && breakoutDistancePct < -3) {
    return `Şüpheci veto: kırılım tabanından uzaklaşmış, kovalama riski (mesafe %${breakoutDistancePct})`;
  }
  if (nearThreshold && Number.isFinite(relativeStrength) && relativeStrength < 0) {
    return `Şüpheci veto: skor eşiğe yakın (${score}) ve göreli güç negatif (${relativeStrength})`;
  }
  if (nearThreshold && (rvol == null || stale)) {
    return stale
      ? "Şüpheci veto: sınırdaki kurulumda veri tazeliği teyidi yok"
      : "Şüpheci veto: sınırdaki kurulumda hacim/RVOL teyidi yok";
  }
  return null;
}

function withEntryDiscipline({ decision, ledger, policy, quotes, verdict, checks }) {
  const action = decision.action || "hold";
  if (action !== "buy") return { verdict, checks, extraReasons: [] };

  let risk;
  try {
    risk = normalizeRiskPolicy(policy);
  } catch (error) {
    return {
      verdict: { ...verdict, allowed: false },
      checks: [...checks, { name: "policy", passed: false, detail: error.message }],
      extraReasons: [error.message]
    };
  }

  if (!isConvictionEnabled(risk)) {
    return { verdict, checks, extraReasons: [] };
  }

  const extraReasons = [];
  const nextChecks = [...checks];
  const openCount = Array.isArray(ledger?.positions) ? ledger.positions.length : 0;
  const concurrentOk = openCount < risk.maxConcurrentPositions;
  const concurrentDetail = concurrentOk
    ? `Açık pozisyon ${openCount}/${risk.maxConcurrentPositions}`
    : `Eşzamanlı pozisyon limiti dolu (${openCount}/${risk.maxConcurrentPositions})`;
  nextChecks.push({ name: "maxConcurrentPositions", passed: concurrentOk, detail: concurrentDetail });
  if (!concurrentOk) extraReasons.push(concurrentDetail);

  const score = Number(decision.score);
  if (Number.isFinite(score)) {
    const scoreOk = score >= risk.minConvictionScore;
    const scoreDetail = scoreOk
      ? `Skor ${score} ≥ ${risk.minConvictionScore}`
      : `Skor eşiği altında (${score} < ${risk.minConvictionScore})`;
    nextChecks.push({ name: "minConvictionScore", passed: scoreOk, detail: scoreDetail });
    if (!scoreOk) extraReasons.push(scoreDetail);
  }

  const skeptical = skepticalVetoReason(decision, risk, quotes);
  nextChecks.push({
    name: "skepticalVeto",
    passed: !skeptical,
    detail: skeptical || "Şüpheci kontrol geçti"
  });
  if (skeptical) extraReasons.push(skeptical);

  if (!extraReasons.length) return { verdict, checks: nextChecks, extraReasons };
  return {
    verdict: { ...verdict, allowed: false, quantity: 0 },
    checks: nextChecks,
    extraReasons
  };
}

function nedenFor({ action, decision, allowed, reasons, holdReason, convictionEnabled = true }) {
  const suffix = convictionEnabled === false ? " · Conviction katmanı kapalı, modlar bağımsız çalışıyor" : "";
  if (action === "hold" || decision === "hold") {
    return `${holdReason || "Bekle: yeni paper giriş yok."}${suffix}`;
  }
  if (!allowed || decision === "veto") {
    return `${reasons[0] || "Veto: risk kapısı paper girişi durdurdu."}${suffix}`;
  }
  const allowedText = action === "sell"
    ? "İzin: paper çıkış risk kapısından geçti."
    : "İzin: risk kapısı paper girişi onayladı.";
  return `${allowedText}${suffix}`;
}

export function runRiskGate({ decision = {}, ledger, policy, quotes, clock, regime } = {}) {
  const verdict = evaluateRisk({ decision, ledger, policy, quotes, clock, regime });
  const action = decision.action || "hold";
  const checks = (verdict.checks || []).map(check => ({
    name: check.name,
    passed: Boolean(check.passed),
    detail: detailFor(check, verdict.reasons || [])
  }));
  const convictionOn = isConvictionEnabled(policy);
  const disciplined = withEntryDiscipline({ decision, ledger, policy, quotes, verdict, checks });
  const reasons = [...(verdict.reasons || []), ...disciplined.extraReasons];
  const allowed = Boolean(disciplined.verdict.allowed) && disciplined.extraReasons.length === 0;

  if (action === "hold") {
    const neden = nedenFor({ action, decision: "hold", allowed: true, reasons: [], holdReason: decision.reason, convictionEnabled: convictionOn });
    return {
      allowed: true,
      decision: "hold",
      vetoReasons: [],
      checks: disciplined.checks,
      quantity: 0,
      price: verdict.price ?? null,
      stop: verdict.stop ?? null,
      dataAgeMs: verdict.dataAgeMs ?? null,
      reasons: [],
      neden
    };
  }

  if (!allowed) {
    const neden = nedenFor({ action, decision: "veto", allowed: false, reasons, convictionEnabled: convictionOn });
    return {
      allowed: false,
      decision: "veto",
      vetoReasons: reasons,
      checks: disciplined.checks,
      quantity: 0,
      price: verdict.price ?? null,
      stop: verdict.stop ?? null,
      dataAgeMs: verdict.dataAgeMs ?? null,
      reasons,
      neden
    };
  }

  const neden = nedenFor({ action, decision: "allow", allowed: true, reasons: [], convictionEnabled: convictionOn });
  return {
    allowed: true,
    decision: "allow",
    vetoReasons: [],
    checks: disciplined.checks,
    quantity: verdict.quantity,
    price: verdict.price ?? null,
    stop: verdict.stop ?? null,
    dataAgeMs: verdict.dataAgeMs ?? null,
    reasons: [],
    neden
  };
}

export { runRiskGate as riskGate };
