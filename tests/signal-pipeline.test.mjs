import test from "node:test";
import assert from "node:assert/strict";
import { runSignalPipeline } from "../packages/core/signal-pipeline.mjs";
import { runRiskGate } from "../packages/core/risk-gate.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

function dailyBars(closes, { volume = 1_000_000, range = 0.3 } = {}) {
  return closes.map((close, index) => ({
    time: Date.parse("2026-09-01T00:00:00.000Z") + index * 86_400_000,
    open: close,
    high: close + range,
    low: Math.max(0.5, close - range),
    close,
    volume: typeof volume === "function" ? volume(index, closes.length) : volume
  }));
}

function quotes(prices) {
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

test("signal pipeline emits a swing buy with Turkish rationale", () => {
  const closes = [
    ...Array.from({ length: 60 }, (_, index) => 50 + index * 0.5),
    ...Array.from({ length: 20 }, (_, index) => 79.2 + (index % 4) * 0.05)
  ];
  const series = dailyBars(closes, { range: 0.15 });
  const spy = dailyBars(Array.from({ length: 80 }, (_, index) => 100 + index * 0.2));
  const pipeline = runSignalPipeline({
    mode: "swing",
    quotes: quotes({ NVDA: series.at(-1).close, SPY: spy.at(-1).close }),
    dailyBars: { NVDA: series, SPY: spy, QQQ: spy },
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    clock: { date: "2026-12-21", minute: 600, now: Date.parse("2026-12-21T15:00:00.000Z") },
    dataFresh: true
  });
  assert.equal(pipeline.liveExecution, "locked");
  assert.ok(pipeline.screenedCount >= 1);
  assert.equal(pipeline.topSignal.mode, "swing");
  assert.equal(pipeline.topSignal.symbol, "NVDA");
  assert.equal(pipeline.topSignal.side, "buy");
  assert.match(pipeline.topSignal.rationale, /Swing/);
});

test("signal pipeline emits a breakout and sector signal", () => {
  const breakoutCloses = [
    ...Array.from({ length: 50 }, (_, index) => 80 + index * 0.4),
    ...Array.from({ length: 19 }, (_, index) => 100 + (index % 3) * 0.08),
    100.4
  ];
  const aapl = dailyBars(breakoutCloses, {
    range: 0.12,
    volume: (index, total) => index === total - 1 ? 2_400_000 : 1_000_000
  });
  const breakout = runSignalPipeline({
    mode: "breakout",
    quotes: quotes({ AAPL: 100.4 }),
    dailyBars: { AAPL: aapl, SPY: aapl, QQQ: aapl },
    policy: DEFAULT_RISK_POLICY,
    dataFresh: true
  });
  assert.equal(breakout.topSignal.side, "buy");
  assert.match(breakout.topSignal.rationale, /Breakout|sıkışma/i);

  const spy = dailyBars(Array.from({ length: 70 }, (_, index) => 100 + index * 0.15));
  const xlk = dailyBars(Array.from({ length: 70 }, (_, index) => 80 + index * 0.45));
  const sector = runSignalPipeline({
    mode: "sector",
    quotes: quotes({ SPY: spy.at(-1).close, XLK: xlk.at(-1).close }),
    dailyBars: { SPY: spy, XLK: xlk, QQQ: spy },
    policy: DEFAULT_RISK_POLICY,
    dataFresh: true
  });
  assert.equal(sector.topSignal.symbol, "XLK");
  assert.match(sector.topSignal.rationale, /Endeks \/ ETF/);
});

test("signal pipeline explains a zero-candidate scan", () => {
  const pipeline = runSignalPipeline({
    mode: "swing",
    quotes: { connected: true, stale: false, snapshot: { quotes: [] } },
    dailyBars: {},
    policy: DEFAULT_RISK_POLICY,
    dataFresh: true
  });
  assert.equal(pipeline.screenedCount, 0);
  assert.match(pipeline.scanReason, /Görünür USD hisse yok/);
});

test("risk gate allows a clean paper buy and vetoes kill switch or stale feed", () => {
  const ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  const clock = { now: Date.parse("2026-12-21T15:00:00.000Z"), date: "2026-12-21", minute: 600 };
  const decision = { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4 };
  const allowed = runRiskGate({
    decision,
    ledger,
    policy: DEFAULT_RISK_POLICY,
    quotes: quotes({ SOXL: 40 }),
    clock
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.decision, "allow");
  assert.ok(allowed.checks.every(check => "detail" in check));

  const killed = runRiskGate({
    decision,
    ledger,
    policy: { ...DEFAULT_RISK_POLICY, killSwitch: true },
    quotes: quotes({ SOXL: 40 }),
    clock
  });
  assert.equal(killed.allowed, false);
  assert.equal(killed.decision, "veto");
  assert.match(killed.vetoReasons.join(" "), /Kill Switch/);

  const stale = runRiskGate({
    decision,
    ledger,
    policy: DEFAULT_RISK_POLICY,
    quotes: { ...quotes({ SOXL: 40 }), stale: true, connected: false },
    clock
  });
  assert.equal(stale.decision, "veto");
  assert.match(stale.vetoReasons.join(" "), /eski|yok/);
});
