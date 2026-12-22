import test from "node:test";
import assert from "node:assert/strict";
import { classifyMarketRegime, scoreCandidate, screenCandidates } from "../packages/core/stock-screener.mjs";
import { parseDailyBars } from "../packages/core/market-history.mjs";

function barsFromCloses(closes, { volume = 1_000_000, range = 1 } = {}) {
  return closes.map((close, index) => ({
    time: Date.parse("2026-01-02T00:00:00.000Z") + index * 86_400_000,
    open: close,
    high: close + range,
    low: Math.max(0.5, close - range),
    close,
    volume: typeof volume === "function" ? volume(index, closes.length) : volume
  }));
}

function trendCloses(start, days, step) {
  return Array.from({ length: days }, (_, index) => start + index * step);
}

test("classifies a rising benchmark as risk_on with a Turkish explanation", () => {
  const spy = barsFromCloses(trendCloses(100, 80, 0.6), { range: 0.4 });
  const result = classifyMarketRegime({ benchmarkBars: { SPY: spy } });
  assert.equal(result.regime, "risk_on");
  assert.equal(result.benchmark, "SPY");
  assert.match(result.explanation, /risk iştahı|üzerinde/i);
});

test("classifies a falling high-volatility benchmark as risk_off", () => {
  const closes = trendCloses(140, 80, -0.8).map((close, index) => close + (index % 2 === 0 ? 4 : -4));
  const spy = barsFromCloses(closes, { range: 5 });
  const result = classifyMarketRegime({ benchmarkBars: { SPY: spy } });
  assert.equal(result.regime, "risk_off");
  assert.match(result.explanation, /riskten kaçınıyor|risk-off|altında|oynaklık/i);
});

test("falls back to neutral when history is missing", () => {
  const result = classifyMarketRegime({ benchmarkBars: {}, fallbackBars: {} });
  assert.equal(result.regime, "neutral");
  assert.match(result.explanation, /yeterli endeks geçmişi yok/);
});

test("scores a tight momentum candidate higher than a loose laggard", () => {
  const benchmark = barsFromCloses(trendCloses(100, 80, 0.2), { range: 0.5 });
  const leaderCloses = [...trendCloses(50, 60, 0.5), ...Array.from({ length: 20 }, (_, i) => 80 + (i % 3) * 0.15)];
  const laggardCloses = trendCloses(90, 80, -0.25);
  const leader = scoreCandidate({
    symbol: "NVDA",
    bars: barsFromCloses(leaderCloses, { range: 0.25, volume: (index, total) => index > total - 3 ? 2_400_000 : 1_000_000 }),
    benchmarkBars: benchmark,
    quote: { symbol: "NVDA", price: leaderCloses.at(-1), market: "US" },
    regime: "risk_on",
    dataFresh: true
  });
  const laggard = scoreCandidate({
    symbol: "XYZ",
    bars: barsFromCloses(laggardCloses, { range: 3.5, volume: 400_000 }),
    benchmarkBars: benchmark,
    quote: { symbol: "XYZ", price: laggardCloses.at(-1), market: "US" },
    regime: "risk_on",
    dataFresh: true
  });
  assert.equal(leader.symbol, "NVDA");
  assert.ok(leader.score > laggard.score);
  assert.ok(leader.score >= 0 && leader.score <= 100);
  assert.equal(typeof leader.metrics.tightness, "number");
  assert.equal(typeof leader.metrics.relativeStrength, "number");
  assert.equal(leader.metrics.trendAligned, true);
  assert.ok(leader.reasons.length >= 3);
  assert.equal(leader.dataFresh, true);
});

test("missing volume and short history return warnings instead of throwing", () => {
  const short = scoreCandidate({
    symbol: "AMD",
    bars: barsFromCloses([10, 10.2, 10.1], { volume: null }),
    dataFresh: false
  });
  assert.equal(short.stage, "insufficient");
  assert.ok(short.warnings.some(item => /Yetersiz geçmiş/.test(item)));
  assert.equal(short.metrics.rvol, null);
  const noVolume = scoreCandidate({
    symbol: "AMD",
    bars: barsFromCloses(trendCloses(20, 60, 0.1)).map(bar => ({ ...bar, volume: null })),
    dataFresh: true
  });
  assert.equal(noVolume.metrics.rvol, null);
  assert.ok(noVolume.warnings.some(item => /RVOL/.test(item)));
});

test("screenCandidates ranks symbols and keeps the required candidate shape", () => {
  const spy = barsFromCloses(trendCloses(100, 80, 0.3));
  const strong = barsFromCloses(trendCloses(40, 80, 0.45), { volume: 2_000_000 });
  const weak = barsFromCloses(trendCloses(40, 80, -0.1), { volume: 500_000, range: 2 });
  const report = screenCandidates({
    symbols: ["weak", "NVDA", "NVDA"],
    histories: { SPY: spy, NVDA: strong, WEAK: weak },
    quotes: [{ symbol: "NVDA", price: strong.at(-1).close, market: "US" }],
    dataFresh: true
  });
  assert.equal(report.candidates.length, 2);
  assert.equal(report.candidates[0].symbol, "NVDA");
  for (const key of ["symbol", "market", "score", "regime", "stage", "metrics", "reasons", "warnings", "dataFresh"]) {
    assert.equal(key in report.candidates[0], true, key);
  }
  assert.equal(report.execution, "paper");
  assert.equal(report.liveExecution, "locked");
});

test("parseDailyBars keeps ohlcv rows from a chart series", () => {
  const bars = parseDailyBars({
    timestamp: [1_700_000_000, 1_700_086_400],
    indicators: {
      quote: [{ open: [10, 11], high: [12, 12], low: [9, 10], close: [11, 11.5], volume: [100, 120] }],
      adjclose: [{ adjclose: [11, 11.5] }]
    }
  });
  assert.equal(bars.length, 2);
  assert.equal(bars[1].close, 11.5);
  assert.equal(bars[1].volume, 120);
});
