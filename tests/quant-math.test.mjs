import test from "node:test";
import assert from "node:assert/strict";
import {
  breakEvenWinRate,
  estimateEdge,
  fractionalKelly,
  ledgerEdgeStats,
  planBuySize,
  riskRewardRatio
} from "../packages/core/quant-math.mjs";
import { sizeBuyQuantity } from "../packages/core/evaluate-risk.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

test("risk-reward, break-even win rate, and quarter-Kelly stay deterministic", () => {
  assert.equal(riskRewardRatio({ price: 40, stop: 38.8, target: 42.4 }), 2);
  assert.equal(breakEvenWinRate(2), 0.3333);
  assert.equal(riskRewardRatio({ price: 40, stop: 40, target: 42 }), null);
  const kelly = fractionalKelly({ winRate: 0.5, rewardRisk: 2 });
  assert.equal(kelly, 0.0625);
});

test("small paper history uses a labeled cautious prior instead of a fabricated edge", () => {
  const edge = estimateEdge({
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    price: 40,
    stop: 38.8,
    target: 42.4
  });
  assert.equal(edge.source, "cautious-prior");
  assert.equal(edge.educational, true);
  assert.match(edge.label, /Eğitim amaçlı temkinli öncül/);
  assert.equal(edge.rewardRisk, 2);
});

test("fractional Kelly can tighten size and never exceeds the user risk cap", () => {
  const fresh = planBuySize({
    price: 40,
    stop: 38.8,
    target: 42.4,
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(fresh.userRiskPct, 1);
  assert.ok(fresh.appliedRiskPct <= 1);
  assert.match(fresh.rationale, /Boyut:/);

  const weak = createPaperLedger(DEFAULT_RISK_POLICY, {
    cash: 100,
    trades: Array.from({ length: 10 }, (_, index) => ({
      side: "sell",
      symbol: "AAA",
      quantity: 1,
      price: 9,
      realizedPnl: index < 8 ? -1 : 0.2
    }))
  });
  const tightened = planBuySize({
    price: 40,
    stop: 38.8,
    target: 42.4,
    ledger: weak,
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(tightened.source, "paper-ledger");
  assert.ok(tightened.appliedRiskPct <= DEFAULT_RISK_POLICY.riskPerTradePct);
  assert.equal(tightened.tightened, true);

  const baseline = sizeBuyQuantity({
    price: 40,
    stop: 38.8,
    target: 42.4,
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY
  });
  const reduced = sizeBuyQuantity({
    price: 40,
    stop: 38.8,
    target: 42.4,
    ledger: weak,
    policy: DEFAULT_RISK_POLICY
  });
  assert.ok(baseline > 0);
  assert.ok(reduced > 0);
  assert.ok(reduced <= baseline);
});

test("ledger edge stats count closed paper trades only", () => {
  const stats = ledgerEdgeStats({
    trades: [
      { side: "buy", realizedPnl: 0 },
      { side: "sell", realizedPnl: 2 },
      { side: "stop", realizedPnl: -1 }
    ]
  });
  assert.equal(stats.tradeCount, 2);
  assert.equal(stats.winRate, 0.5);
  assert.equal(stats.expectancy, 0.5);
});
