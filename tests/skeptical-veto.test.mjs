import test from "node:test";
import assert from "node:assert/strict";
import { runRiskGate } from "../packages/core/risk-gate.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";
import { buildMorningBrief } from "../packages/core/nightly-research.mjs";

const clock = { now: Date.parse("2026-12-21T15:00:00.000Z"), date: "2026-12-21", minute: 600 };

function quotes(prices = { SOXL: 40 }) {
  return {
    connected: true,
    stale: false,
    ageMs: 400,
    snapshot: {
      capturedAt: "2026-12-21T15:00:00.000Z",
      quotes: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, currency: "USD", market: "US" }))
    }
  };
}

test("skeptical veto blocks an overextended buy and explains why in Turkish", () => {
  const result = runRiskGate({
    decision: {
      action: "buy",
      symbol: "SOXL",
      stop: 38.8,
      target: 42.4,
      score: 80,
      price: 40,
      metrics: { price: 40, sma20: 35, relativeStrength: 4, rvol: 1.4 }
    },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(result.allowed, false);
  assert.equal(result.decision, "veto");
  assert.match(result.neden, /Şüpheci veto/);
  assert.match(result.vetoReasons.join(" "), /SMA20/);
});

test("skeptical veto blocks a borderline score with weak relative strength", () => {
  const result = runRiskGate({
    decision: {
      action: "buy",
      symbol: "SOXL",
      stop: 38.8,
      score: 67,
      price: 40,
      metrics: { price: 40, sma20: 39, relativeStrength: -2.4, rvol: 1.3 }
    },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(result.decision, "veto");
  assert.match(result.neden, /Şüpheci veto: skor eşiğe yakın/);
});

test("skeptical veto blocks weak reward-to-risk and noise stops", () => {
  const poorRr = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 40.6, price: 40, score: 80 },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(poorRr.decision, "veto");
  assert.match(poorRr.neden, /ödül\/risk zayıf/);

  const tight = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 39.95, target: 42.4, price: 40, score: 80 },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(tight.decision, "veto");
  assert.match(tight.neden, /gürültü kadar dar|çok sıkı|stop/i);

  const zeroStop = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 0, target: 42.4, price: 40, score: 80 },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(zeroStop.allowed, false);
  assert.match(zeroStop.neden, /Stop|stop|Veto/);
});

test("skeptical veto blocks a borderline setup with only one confirming factor", () => {
  const result = runRiskGate({
    decision: {
      action: "buy",
      symbol: "SOXL",
      stop: 38.8,
      target: 42.4,
      score: 67,
      price: 40,
      metrics: { price: 40, sma20: 39.4, relativeStrength: 1.2, rvol: 1.05, trendAligned: false }
    },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(result.decision, "veto");
  assert.match(result.neden, /tek faktör teyidi zayıf/);
});

test("clean buy, hold, and sell still return a Turkish neden", () => {
  const ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  const allowed = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4 },
    ledger,
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(allowed.decision, "allow");
  assert.match(allowed.neden, /İzin/);
  assert.match(allowed.neden, /Boyut:/);
  assert.equal(allowed.checks.some(check => check.name === "edgeSizing"), true);

  const hold = runRiskGate({
    decision: { action: "hold", reason: "Kurulum yok" },
    ledger,
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(hold.decision, "hold");
  assert.match(hold.neden, /Kurulum yok|Bekle/);

  const sellLedger = createPaperLedger(DEFAULT_RISK_POLICY, {
    cash: 60,
    positions: [{ symbol: "SOXL", quantity: 1, averageEntry: 40, lastPrice: 40 }]
  });
  const sell = runRiskGate({
    decision: { action: "sell", symbol: "SOXL" },
    ledger: sellLedger,
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes(),
    clock
  });
  assert.equal(sell.allowed, true);
  assert.match(sell.neden, /İzin/);
});

test("morning brief stays local, educational, and off by default", () => {
  const brief = buildMorningBrief({
    decisions: [
      { time: "2026-12-23T15:00:00.000Z", mode: "swing", symbol: "NVDA", action: "buy", quantity: 0, price: 80, reason: "Şüpheci veto: fiyat SMA20'nin %8 üzerine uzamış", checks: [{ name: "skepticalVeto", passed: false }] }
    ],
    ledger: { trades: [{ side: "sell", realizedPnl: 2.5, mode: "swing" }] },
    candidates: [{ symbol: "NVDA", score: 74 }],
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(brief.enabled, false);
  assert.equal(brief.liveExecution, "locked");
  assert.match(brief.protectedBy, /şüpheci veto|korudu|veto/i);
  assert.equal(brief.takeaways.length, 2);
  assert.ok(brief.highlights.length >= 3);
});
