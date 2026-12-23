import { evaluateRisk } from "./evaluate-risk.mjs";

function detailFor(check, reasons) {
  if (check?.detail) return String(check.detail);
  if (check?.passed) return "Geçti";
  return reasons[0] || "Kontrol başarısız";
}

export function runRiskGate({ decision = {}, ledger, policy, quotes, clock, regime } = {}) {
  const verdict = evaluateRisk({ decision, ledger, policy, quotes, clock, regime });
  const action = decision.action || "hold";
  const checks = (verdict.checks || []).map(check => ({
    name: check.name,
    passed: Boolean(check.passed),
    detail: detailFor(check, verdict.reasons || [])
  }));

  if (action === "hold") {
    return {
      allowed: true,
      decision: "hold",
      vetoReasons: [],
      checks,
      quantity: 0,
      price: verdict.price ?? null,
      stop: verdict.stop ?? null,
      dataAgeMs: verdict.dataAgeMs ?? null,
      reasons: []
    };
  }

  if (!verdict.allowed) {
    return {
      allowed: false,
      decision: "veto",
      vetoReasons: [...(verdict.reasons || [])],
      checks,
      quantity: 0,
      price: verdict.price ?? null,
      stop: verdict.stop ?? null,
      dataAgeMs: verdict.dataAgeMs ?? null,
      reasons: [...(verdict.reasons || [])]
    };
  }

  return {
    allowed: true,
    decision: "allow",
    vetoReasons: [],
    checks,
    quantity: verdict.quantity,
    price: verdict.price ?? null,
    stop: verdict.stop ?? null,
    dataAgeMs: verdict.dataAgeMs ?? null,
    reasons: []
  };
}

export { runRiskGate as riskGate };
