import { evaluateRisk } from "./evaluate-risk.mjs";
import { planBuySize, riskRewardRatio } from "./quant-math.mjs";
import { isConvictionEnabled, normalizeRiskPolicy } from "./risk-policy.mjs";

const MIN_REWARD_RISK = 1.5;
const MIN_STOP_DISTANCE_PCT = 0.25;
const MIN_STOP_ATR_MULT = 0.2;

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

function flagOf(decision, key) {
  if (typeof decision?.[key] === "boolean") return decision[key];
  if (typeof decision?.metrics?.[key] === "boolean") return decision.metrics[key];
  return null;
}

function skepticalVetoReason(decision, policy, quotes, resolved = {}) {
  const price = Number.isFinite(resolved.price) ? resolved.price
    : (Number.isFinite(decision.price) ? decision.price : metricOf(decision, "price"));
  const sma20 = metricOf(decision, "sma20");
  const breakoutDistancePct = metricOf(decision, "breakoutDistancePct");
  const relativeStrength = metricOf(decision, "relativeStrength");
  const rvol = metricOf(decision, "rvol");
  const atr = metricOf(decision, "atr");
  const trendAligned = flagOf(decision, "trendAligned");
  const score = Number(decision.score);
  const minScore = Number.isFinite(policy?.minConvictionScore) ? policy.minConvictionScore : 65;
  const nearThreshold = Number.isFinite(score) && score < minScore + 5;
  const stale = quotes?.stale === true || quotes?.connected === false || decision.dataFresh === false;
  const stop = Number.isFinite(resolved.stop) ? resolved.stop : (Number.isFinite(decision.stop) ? decision.stop : null);
  const target = Number.isFinite(decision.target) ? decision.target : null;

  if (Number.isFinite(price) && Number.isFinite(sma20) && sma20 > 0 && price > sma20 * 1.08) {
    return `Şüpheci veto: fiyat SMA20'nin %8 üzerine uzamış (${price.toFixed(2)} > ${(sma20 * 1.08).toFixed(2)})`;
  }
  if (Number.isFinite(breakoutDistancePct) && breakoutDistancePct < -3) {
    return `Şüpheci veto: kırılım tabanından uzaklaşmış, kovalama riski (mesafe %${breakoutDistancePct})`;
  }
  if (Number.isFinite(price) && price > 0 && (stop == null || !(stop > 0) || stop >= price)) {
    return "Şüpheci veto: stop sıfır, eksik veya fiyatın üstünde";
  }
  if (Number.isFinite(price) && price > 0 && Number.isFinite(stop) && stop > 0 && stop < price) {
    const distance = price - stop;
    const distancePct = distance / price * 100;
    if (distancePct < MIN_STOP_DISTANCE_PCT) {
      return `Şüpheci veto: stop gürültü kadar dar (%${distancePct.toFixed(2)} < %${MIN_STOP_DISTANCE_PCT})`;
    }
    if (Number.isFinite(atr) && atr > 0 && distance < atr * MIN_STOP_ATR_MULT) {
      return `Şüpheci veto: stop volatiliteye göre çok sıkı (${distance.toFixed(2)} < ${(atr * MIN_STOP_ATR_MULT).toFixed(2)} ATR)`;
    }
  }
  const rewardRisk = riskRewardRatio({ price, stop, target });
  if (Number.isFinite(rewardRisk) && rewardRisk < MIN_REWARD_RISK) {
    return `Şüpheci veto: ödül/risk zayıf (R=${rewardRisk.toFixed(2)} < ${MIN_REWARD_RISK})`;
  }
  if (nearThreshold && Number.isFinite(relativeStrength) && relativeStrength < 0) {
    return `Şüpheci veto: skor eşiğe yakın (${score}) ve göreli güç negatif (${relativeStrength})`;
  }
  if (nearThreshold && (rvol == null || stale)) {
    return stale
      ? "Şüpheci veto: sınırdaki kurulumda veri tazeliği teyidi yok"
      : "Şüpheci veto: sınırdaki kurulumda hacim/RVOL teyidi yok";
  }
  if (nearThreshold) {
    const confirmations = [
      Number.isFinite(rvol) && rvol >= 1.2,
      Number.isFinite(relativeStrength) && relativeStrength > 0,
      trendAligned === true
    ].filter(Boolean).length;
    if (confirmations <= 1) {
      return `Şüpheci veto: sınırdaki kurulumda tek faktör teyidi zayıf (${confirmations} onay)`;
    }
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

  const skeptical = skepticalVetoReason(decision, risk, quotes, { price: verdict.price, stop: verdict.stop });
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

// A buy whose target gain cannot pay for buying and selling loses money even when it is right.
function feeVeto({ decision, fee, price, quantity }) {
  if ((decision.action || "hold") !== "buy" || !(fee > 0) || !(quantity > 0)) return null;
  const target = Number.isFinite(decision.target) ? decision.target : null;
  if (!(price > 0) || target == null) return "Veto: hedef fiyat yok · işlem ücreti karşılanıyor mu hesaplanamadı";
  const gain = (target - price) * quantity;
  const cost = fee * 2;
  if (gain > cost) return null;
  return `Veto: hedef kazanç $${Math.max(0, gain).toFixed(2)} al-sat ücretini ($${cost.toFixed(2)}) karşılamıyor`;
}

function sizingForBuy({ decision, ledger, policy, price, stop }) {
  if ((decision.action || "hold") !== "buy") return null;
  try {
    return planBuySize({
      price: Number.isFinite(price) ? price : decision.price,
      stop: Number.isFinite(stop) ? stop : decision.stop,
      target: decision.target,
      ledger,
      policy
    });
  } catch {
    return null;
  }
}

function withSizingCheck(checks, sizing) {
  if (!sizing) return checks;
  return [...checks, { name: "edgeSizing", passed: true, detail: sizing.rationale }];
}

function nedenFor({ action, decision, allowed, reasons, holdReason, convictionEnabled = true, sizing }) {
  const suffix = convictionEnabled === false ? " · Conviction katmanı kapalı, modlar bağımsız çalışıyor" : "";
  const math = sizing?.rationale ? ` ${sizing.rationale}.` : "";
  if (action === "hold" || decision === "hold") {
    return `${holdReason || "Bekle: yeni paper giriş yok."}${suffix}`;
  }
  if (!allowed || decision === "veto") {
    return `${reasons[0] || "Veto: risk kapısı paper girişi durdurdu."}${math}${suffix}`;
  }
  const allowedText = action === "sell"
    ? "İzin: paper çıkış risk kapısından geçti."
    : "İzin: risk kapısı paper girişi onayladı.";
  return `${allowedText}${math}${suffix}`;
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
  const sizing = sizingForBuy({ decision, ledger, policy, price: verdict.price, stop: verdict.stop });
  const sizedChecks = withSizingCheck(disciplined.checks, sizing);
  const feeReason = feeVeto({ decision, fee: Number(policy?.orderFeeUsd), price: verdict.price, quantity: verdict.quantity });
  if (feeReason) sizedChecks.push({ name: "orderFee", passed: false, detail: feeReason });
  const reasons = [...(verdict.reasons || []), ...disciplined.extraReasons, ...(feeReason ? [feeReason] : [])];
  const allowed = Boolean(disciplined.verdict.allowed) && disciplined.extraReasons.length === 0 && !feeReason;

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
    const neden = nedenFor({ action, decision: "veto", allowed: false, reasons, convictionEnabled: convictionOn, sizing });
    return {
      allowed: false,
      decision: "veto",
      vetoReasons: reasons,
      checks: sizedChecks,
      quantity: 0,
      price: verdict.price ?? null,
      stop: verdict.stop ?? null,
      dataAgeMs: verdict.dataAgeMs ?? null,
      reasons,
      neden,
      sizing
    };
  }

  const neden = nedenFor({ action, decision: "allow", allowed: true, reasons: [], convictionEnabled: convictionOn, sizing });
  return {
    allowed: true,
    decision: "allow",
    vetoReasons: [],
    checks: sizedChecks,
    quantity: verdict.quantity,
    price: verdict.price ?? null,
    stop: verdict.stop ?? null,
    dataAgeMs: verdict.dataAgeMs ?? null,
    reasons: [],
    neden,
    sizing
  };
}

export { runRiskGate as riskGate };
export { skepticalVetoReason };
