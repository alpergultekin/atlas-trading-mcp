import test from "node:test";
import assert from "node:assert/strict";
import { createBrokerExecutor, resolveExecutor } from "../packages/core/executors.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { evaluatePaperQualification } from "../packages/core/paper-qualification.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

test("paper qualification stays closed until session, breach, and drawdown gates pass", () => {
  const early = evaluatePaperQualification({
    ledger: createPaperLedger(DEFAULT_RISK_POLICY, { sessions: ["2026-12-01"], riskBreaches: 0, cash: 100, equityPeak: 100 }),
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(early.qualified, false);
  assert.equal(early.liveLocked, true);
  assert.equal(early.gates.find(gate => gate.name === "minSessions").passed, false);

  const sessions = Array.from({ length: 30 }, (_, index) => `2026-11-${String(index + 1).padStart(2, "0")}`);
  const ready = evaluatePaperQualification({
    ledger: createPaperLedger(DEFAULT_RISK_POLICY, { sessions, riskBreaches: 0, cash: 100, equityPeak: 100 }),
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(ready.qualified, true);
  assert.equal(ready.liveEligible, false);
  assert.equal(ready.liveLocked, true);

  const breached = evaluatePaperQualification({
    ledger: createPaperLedger(DEFAULT_RISK_POLICY, { sessions, riskBreaches: 1, cash: 100, equityPeak: 100 }),
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(breached.qualified, false);

  const drawn = evaluatePaperQualification({
    ledger: createPaperLedger(DEFAULT_RISK_POLICY, { sessions, riskBreaches: 0, cash: 80, equityPeak: 100 }),
    policy: { ...DEFAULT_RISK_POLICY, maxDrawdownPercent: 10 }
  });
  assert.equal(drawn.qualified, false);
  assert.equal(drawn.gates.find(gate => gate.name === "maxDrawdown").passed, false);
});

test("BrokerExecutor stays disabled and cannot be selected", async () => {
  const broker = createBrokerExecutor();
  assert.equal(broker.enabled, false);
  await assert.rejects(() => broker.execute({}), /devre dışı/);
  assert.throws(() => resolveExecutor("broker"), /devre dışı|BrokerExecutor/);
  assert.equal(resolveExecutor("paper").id, "paper");
});
