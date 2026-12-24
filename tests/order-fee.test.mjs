import assert from "node:assert/strict";
import test from "node:test";
import { runRiskGate } from "../packages/core/risk-gate.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY, normalizeLiveGuardrails } from "../packages/core/risk-policy.mjs";

const now = Date.parse("2026-12-21T15:00:00.000Z");
const policy = { ...DEFAULT_RISK_POLICY, capital: 10_000, maxOrderValue: 1000, convictionEnabled: false };
const quotes = { connected: true, stale: false, ageMs: 100, snapshot: { capturedAt: new Date(now).toISOString(), quotes: [{ symbol: "AAPL", price: 100, currency: "USD", market: "US" }] } };

function gate(quantity, orderFeeUsd, target = 106) {
  return runRiskGate({
    decision: { action: "buy", symbol: "AAPL", price: 100, stop: 97, target, quantity, dataFresh: true },
    ledger: createPaperLedger(policy), policy: { ...policy, orderFeeUsd }, quotes, clock: { now }
  });
}

test("a buy must be able to earn back the round-trip fee", () => {
  const small = gate(0.2, 1.5);
  assert.equal(small.allowed, false);
  assert.match(small.neden, /ücretini/);
  assert.equal(gate(1, 1.5).allowed, true);
  assert.equal(gate(1, 1.5, null).allowed, false);
  assert.equal(gate(0.2, 0).allowed, true);
  assert.equal(normalizeLiveGuardrails({}).feePerOrderUsd, 1.5);
});
