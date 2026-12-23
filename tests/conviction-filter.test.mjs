import test from "node:test";
import assert from "node:assert/strict";
import { applyConvictionFilter, convictionStopPrice, evaluateCandidateConviction, weightedConvictionScore } from "../packages/core/conviction-filter.mjs";
import { convictionWeightShares } from "../packages/core/risk-policy.mjs";
import { runSignalPipeline } from "../packages/core/signal-pipeline.mjs";
import { runRiskGate } from "../packages/core/risk-gate.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY, normalizeRiskPolicy } from "../packages/core/risk-policy.mjs";

function bars(count = 60) {
  return Array.from({ length: count }, (_, index) => ({
    time: Date.parse("2026-09-01T00:00:00.000Z") + index * 86_400_000,
    open: 50 + index * 0.4,
    high: 50.3 + index * 0.4,
    low: 49.8 + index * 0.4,
    close: 50 + index * 0.4,
    volume: 1_000_000
  }));
}

function candidate(overrides = {}) {
  return {
    symbol: "NVDA",
    score: 78,
    stage: "ready",
    dataFresh: true,
    metrics: {
      trendAligned: true,
      rvol: 1.4,
      relativeStrength: 6,
      tightness: 0.62,
      price: 80,
      sma20: 76,
      sma50: 70,
      breakoutDistancePct: 1.1
    },
    ...overrides
  };
}

test("conviction filter passes a complete equity candidate and records Turkish checks", () => {
  const result = evaluateCandidateConviction({
    candidate: candidate(),
    histories: { NVDA: bars() },
    dataFresh: true,
    regime: "risk_on",
    policy: DEFAULT_RISK_POLICY,
    mode: "swing"
  });
  assert.equal(result.passed, true);
  assert.equal(result.checks.length, 7);
  assert.deepEqual(result.checks.map(item => item.label), [
    "Veri ve geçmiş yeterliliği",
    "Skor eşiği",
    "Trend & yapı uyumu",
    "Hacim / RVOL onayı",
    "Piyasa rejimi uyumu",
    "Temel veri",
    "Haber / sosyal"
  ]);
  assert.ok(result.checks.every(item => item.passed));
  assert.ok(result.score >= 65);
  assert.match(result.warnings.join(" "), /Temel veri|nötr/);
  assert.equal(result.availability.fundamentals, "unavailable");
  assert.equal(result.availability.newsSocial, "unavailable");
});

test("conviction filter rejects stale data, low score, and weak history", () => {
  const stale = evaluateCandidateConviction({
    candidate: candidate({ score: 80 }),
    histories: { NVDA: bars() },
    dataFresh: false,
    policy: DEFAULT_RISK_POLICY
  });
  const low = evaluateCandidateConviction({
    candidate: candidate({
      score: 40,
      metrics: {
        trendAligned: false,
        rvol: 0.4,
        relativeStrength: -10,
        tightness: 1.4,
        price: 60,
        sma20: 70,
        sma50: 75,
        breakoutDistancePct: 12
      }
    }),
    histories: { NVDA: bars() },
    dataFresh: true,
    policy: DEFAULT_RISK_POLICY
  });
  const short = evaluateCandidateConviction({
    candidate: candidate({ stage: "insufficient" }),
    histories: { NVDA: bars(12) },
    dataFresh: true,
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(stale.passed, false);
  assert.match(stale.rejectedReasons.join(" "), /taze değil/);
  assert.equal(low.passed, false);
  assert.match(low.rejectedReasons.join(" "), /Skor eşiği altında/);
  assert.equal(short.passed, false);
  assert.match(short.rejectedReasons.join(" "), /Yetersiz geçmiş/);
});

test("missing volume is a non-fatal RVOL note and risk-off respects the entry block", () => {
  const neutralVolume = evaluateCandidateConviction({
    candidate: candidate({ metrics: { ...candidate().metrics, rvol: null } }),
    histories: { NVDA: bars() },
    dataFresh: true,
    regime: "neutral",
    policy: DEFAULT_RISK_POLICY
  });
  const flagged = evaluateCandidateConviction({
    candidate: candidate(),
    histories: { NVDA: bars() },
    dataFresh: true,
    regime: "risk_off",
    policy: { ...DEFAULT_RISK_POLICY, blockEntriesInRiskOff: false }
  });
  const blocked = evaluateCandidateConviction({
    candidate: candidate(),
    histories: { NVDA: bars() },
    dataFresh: true,
    regime: "risk_off",
    policy: { ...DEFAULT_RISK_POLICY, blockEntriesInRiskOff: true }
  });
  assert.equal(neutralVolume.passed, true);
  assert.match(neutralVolume.checks.find(item => item.id === "volume").detail, /nötr|RVOL/);
  assert.equal(flagged.passed, true);
  assert.match(flagged.checks.find(item => item.id === "regime").detail, /risk-off/);
  assert.equal(blocked.passed, false);
  assert.match(blocked.rejectedReasons.join(" "), /risk-off/);
});

test("conviction ranks passing names and keeps a single slot by default", () => {
  const histories = { NVDA: bars(), AAPL: bars(), AMD: bars() };
  const result = applyConvictionFilter({
    candidates: [
      candidate({ symbol: "AAPL", score: 70, metrics: { ...candidate().metrics, relativeStrength: 2, rvol: 1.1 } }),
      candidate({ symbol: "NVDA", score: 88, metrics: { ...candidate().metrics, relativeStrength: 9, rvol: 1.8, tightness: 0.5 } }),
      candidate({
        symbol: "AMD",
        score: 40,
        metrics: { trendAligned: false, rvol: 0.4, relativeStrength: -10, tightness: 1.4, price: 60, sma20: 70, sma50: 75, breakoutDistancePct: 12 }
      })
    ],
    histories,
    dataFresh: true,
    regime: "risk_on",
    policy: DEFAULT_RISK_POLICY,
    positions: [],
    mode: "swing"
  });
  assert.equal(result.passed, true);
  assert.equal(result.selectedSymbol, "NVDA");
  assert.deepEqual(result.selectedSymbols, ["NVDA"]);
  assert.equal(result.minConvictionScore, 65);
  assert.equal(result.maxConcurrentPositions, 1);
  assert.ok(result.passedCount >= 2);

  const full = applyConvictionFilter({
    candidates: [candidate({ symbol: "NVDA", score: 88 })],
    histories,
    dataFresh: true,
    policy: DEFAULT_RISK_POLICY,
    positions: [{ symbol: "AAPL" }],
    mode: "swing"
  });
  assert.equal(full.passed, false);
  assert.equal(full.selectedSymbol, null);
  assert.match(full.rejectedReasons.join(" "), /Eşzamanlı pozisyon limiti dolu \(1\/1\)/);
});

test("risk gate vetoes low conviction buys and full slots but still allows sells", () => {
  const clock = { now: Date.parse("2026-12-21T15:00:00.000Z"), date: "2026-12-21", minute: 600 };
  const quotes = {
    connected: true,
    stale: false,
    ageMs: 400,
    snapshot: {
      capturedAt: "2026-12-21T15:00:00.000Z",
      quotes: [
        { symbol: "SOXL", price: 40, currency: "USD", market: "US" },
        { symbol: "NVDA", price: 80, currency: "USD", market: "US" }
      ]
    }
  };
  const low = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 50 },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes,
    clock
  });
  assert.equal(low.allowed, false);
  assert.match(low.vetoReasons.join(" "), /Skor eşiği altında \(50 < 65\)/);

  const fullLedger = createPaperLedger(DEFAULT_RISK_POLICY, {
    cash: 60,
    positions: [{ symbol: "NVDA", quantity: 1, averageEntry: 80, lastPrice: 80 }]
  });
  const capped = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 80 },
    ledger: fullLedger,
    policy: { ...DEFAULT_RISK_POLICY, maxOpenPositions: 2, maxConcurrentPositions: 1 },
    quotes,
    clock
  });
  assert.equal(capped.allowed, false);
  assert.match(capped.vetoReasons.join(" "), /Eşzamanlı pozisyon limiti dolu \(1\/1\)/);

  const sell = runRiskGate({
    decision: { action: "sell", symbol: "NVDA" },
    ledger: fullLedger,
    policy: { ...DEFAULT_RISK_POLICY, maxConcurrentPositions: 1 },
    quotes,
    clock
  });
  assert.equal(sell.allowed, true);
  assert.equal(sell.decision, "allow");
});

test("weighted conviction score normalizes custom weights and keeps missing fundamentals neutral", () => {
  const shares = convictionWeightShares({
    trend: 40,
    relativeStrength: 20,
    rvol: 10,
    consolidation: 10,
    liquidityVolatility: 10,
    fundamentals: 5,
    newsSocial: 5
  });
  assert.equal(Math.round(Object.values(shares).reduce((sum, value) => sum + value, 0) * 1000) / 1000, 1);
  const score = weightedConvictionScore({
    trend: 100,
    relativeStrength: 100,
    rvol: 100,
    consolidation: 100,
    liquidityVolatility: 100,
    fundamentals: 50,
    newsSocial: 50
  }, {
    trend: 40,
    relativeStrength: 20,
    rvol: 10,
    consolidation: 10,
    liquidityVolatility: 10,
    fundamentals: 5,
    newsSocial: 5
  });
  assert.ok(score > 80);

  const live = evaluateCandidateConviction({
    candidate: candidate({ fundamentals: { score: 82 }, newsSocial: { score: 74 } }),
    histories: { NVDA: bars() },
    dataFresh: true,
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(live.availability.fundamentals, "live");
  assert.equal(live.availability.newsSocial, "live");
  assert.equal(live.components.fundamentals, 82);
});

test("conviction stop uses the tighter of ATR and the -14% cap", () => {
  const wideAtr = convictionStopPrice({ price: 100, atr: 12, policy: DEFAULT_RISK_POLICY });
  const tightAtr = convictionStopPrice({ price: 100, atrStop: 93, policy: DEFAULT_RISK_POLICY });
  assert.equal(wideAtr, 86);
  assert.equal(tightAtr, 93);
  assert.equal(convictionStopPrice({ price: 50, policy: { convictionStopLossPct: 14 } }), 43);
});

test("legacy risk policy without conviction fields keeps defaults", () => {
  const policy = normalizeRiskPolicy({
    capital: 100,
    maxOrderValue: 100,
    maxDailyLossPercent: 3,
    stopLossPercent: 3,
    maxOpenPositions: 1
  });
  assert.equal(policy.minConvictionScore, 65);
  assert.equal(policy.convictionStopLossPct, 14);
  assert.equal(policy.maxConcurrentPositions, 1);
  assert.equal(policy.riskPerTradePct, 1);
  assert.equal(policy.convictionWeights.trend, 20);
  assert.equal(policy.convictionEnabled, true);
  assert.throws(() => normalizeRiskPolicy({ minConvictionScore: 140 }), /skor eşiği/);
  assert.throws(() => normalizeRiskPolicy({ maxConcurrentPositions: 0 }), /Maksimum açık pozisyon|açık pozisyon/);
});

test("equity pipeline attaches conviction summary for swing candidates", () => {
  const closes = [
    ...Array.from({ length: 60 }, (_, index) => 50 + index * 0.5),
    ...Array.from({ length: 20 }, (_, index) => 79.2 + (index % 4) * 0.05)
  ];
  const series = closes.map((close, index) => ({
    time: Date.parse("2026-09-01T00:00:00.000Z") + index * 86_400_000,
    open: close,
    high: close + 0.15,
    low: Math.max(0.5, close - 0.15),
    close,
    volume: 1_000_000
  }));
  const spy = Array.from({ length: 80 }, (_, index) => 100 + index * 0.2).map((close, index) => ({
    time: Date.parse("2026-09-01T00:00:00.000Z") + index * 86_400_000,
    open: close,
    high: close + 0.3,
    low: close - 0.3,
    close,
    volume: 1_000_000
  }));
  const pipeline = runSignalPipeline({
    mode: "swing",
    quotes: {
      connected: true,
      stale: false,
      ageMs: 400,
      snapshot: {
        capturedAt: "2026-12-21T15:00:00.000Z",
        quotes: [
          { symbol: "NVDA", price: series.at(-1).close, currency: "USD", market: "US" },
          { symbol: "SPY", price: spy.at(-1).close, currency: "USD", market: "US" }
        ]
      }
    },
    dailyBars: { NVDA: series, SPY: spy, QQQ: spy },
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    clock: { date: "2026-12-21", minute: 600, now: Date.parse("2026-12-21T15:00:00.000Z") },
    dataFresh: true
  });
  assert.ok(pipeline.conviction);
  assert.equal(pipeline.conviction.minConvictionScore, 65);
  assert.equal(pipeline.conviction.maxConcurrentPositions, 1);
  assert.equal(pipeline.liveExecution, "locked");
});
