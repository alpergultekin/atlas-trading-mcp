import { evaluateRisk } from "./evaluate-risk.mjs";
import { normalizeRiskPolicy } from "./risk-policy.mjs";

function detailFor(check, reasons) {
  if (check?.detail) return String(check.detail);
  if (check?.passed) return "Geçti";
  return reasons[0] || "Kontrol başarısız";
}

function withEntryDiscipline({ decision, ledger, policy, verdict, checks }) {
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

  if (!extraReasons.length) return { verdict, checks: nextChecks, extraReasons };
  return {
    verdict: { ...verdict, allowed: false, quantity: 0 },
    checks: nextChecks,
    extraReasons
  };
}

export function runRiskGate({ decision = {}, ledger, policy, quotes, clock, regime } = {}) {
  const verdict = evaluateRisk({ decision, ledger, policy, quotes, clock, regime });
  const action = decision.action || "hold";
  const checks = (verdict.checks || []).map(check => ({
    name: check.name,
    passed: Boolean(check.passed),
    detail: detailFor(check, verdict.reasons || [])
  }));
  const disciplined = withEntryDiscipline({ decision, ledger, policy, verdict, checks });
  const reasons = [...(verdict.reasons || []), ...disciplined.extraReasons];
  const allowed = Boolean(disciplined.verdict.allowed) && disciplined.extraReasons.length === 0;

  if (action === "hold") {
    return {
      allowed: true,
      decision: "hold",
      vetoReasons: [],
      checks: disciplined.checks,
      quantity: 0,
      price: verdict.price ?? null,
      stop: verdict.stop ?? null,
      dataAgeMs: verdict.dataAgeMs ?? null,
      reasons: []
    };
  }

  if (!allowed) {
    return {
      allowed: false,
      decision: "veto",
      vetoReasons: reasons,
      checks: disciplined.checks,
      quantity: 0,
      price: verdict.price ?? null,
      stop: verdict.stop ?? null,
      dataAgeMs: verdict.dataAgeMs ?? null,
      reasons
    };
  }

  return {
    allowed: true,
    decision: "allow",
    vetoReasons: [],
    checks: disciplined.checks,
    quantity: verdict.quantity,
    price: verdict.price ?? null,
    stop: verdict.stop ?? null,
    dataAgeMs: verdict.dataAgeMs ?? null,
    reasons: []
  };
}

export { runRiskGate as riskGate };
