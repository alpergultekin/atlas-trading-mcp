import test from "node:test";
import assert from "node:assert/strict";
import { listStrategyModes, resolveActiveMode } from "../packages/core/modes/index.mjs";
import { dayMode } from "../packages/core/modes/day.mjs";
import { breakoutMode } from "../packages/core/modes/breakout.mjs";
import { momentumMode } from "../packages/core/modes/momentum.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

function bar(offsetMin, price, symbol = "AAPL") {
  const start = Date.parse("2026-12-21T14:30:00.000Z");
  return {
    symbol,
    date: "2026-12-21",
    minute: 570 + offsetMin,
    time: new Date(start + offsetMin * 60_000).toISOString(),
    open: price,
    high: price,
    low: price,
    close: price,
    price,
    volume: 100
  };
}

function quotes(prices) {
  return {
    connected: true,
    stale: false,
    snapshot: {
      capturedAt: "2026-12-21T14:50:00.000Z",
      quotes: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, currency: "USD", market: "US" }))
    }
  };
}

const clock = { date: "2026-12-21", minute: 590, early: false };

function dailyBars(closes, { volume = 1_000_000, range = 0.4 } = {}) {
  return closes.map((close, index) => ({
    time: Date.parse("2026-09-01T00:00:00.000Z") + index * 86_400_000,
    open: close,
    high: close + range,
    low: Math.max(0.5, close - range),
    close,
    volume: typeof volume === "function" ? volume(index, closes.length) : volume
  }));
}

test("strategy registry exposes nine modes and activates trend following", () => {
  const modes = listStrategyModes();
  assert.deepEqual(modes.map(mode => mode.id), ["day", "breakout", "momentum", "aggressive_momentum", "swing", "trend_following", "sector", "monthly_strength", "trend_club"]);
  assert.equal(modes.filter(mode => mode.active).length, 9);
  assert.equal(modes.find(mode => mode.id === "aggressive_momentum").label, "Agresif Trend & Momentum");
  assert.equal(modes.find(mode => mode.id === "aggressive_momentum").riskLevel, "high");
  assert.equal(modes.filter(mode => mode.comingSoon).length, 0);
  assert.equal(resolveActiveMode("swing").id, "swing");
  assert.equal(resolveActiveMode("sector").label, "Endeks / ETF");
  assert.equal(resolveActiveMode("trend_following").id, "trend_following");
  assert.equal(resolveActiveMode("trend_following").selectable ?? true, true);
  assert.equal(modes.find(mode => mode.id === "trend_following").selectable, true);
  assert.equal(modes.find(mode => mode.id === "trend_following").active, true);
  assert.equal(modes.find(mode => mode.id === "trend_following").comingSoon, false);
  assert.equal(resolveActiveMode("momentum").id, "momentum");
});

test("breakout mode buys a tight daily consolidation near the highs with RVOL", () => {
  const closes = [
    ...Array.from({ length: 50 }, (_, index) => 80 + index * 0.4),
    ...Array.from({ length: 19 }, (_, index) => 100 + (index % 3) * 0.08),
    100.4
  ];
  const series = dailyBars(closes, {
    range: 0.12,
    volume: (index, total) => index === total - 1 ? 2_400_000 : 1_000_000
  });
  const decisions = breakoutMode.decide({
    dailyBars: { AAPL: series, NVDA: dailyBars(closes.map(value => value + 20), { range: 1.8 }) },
    quotes: quotes({ AAPL: 100.4, NVDA: 120 }),
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    clock
  });
  assert.equal(decisions[0].action, "buy");
  assert.equal(decisions[0].symbol, "AAPL");
  assert.match(decisions[0].reason, /Breakout|sıkışma/i);
});

test("momentum mode ranks symbols and buys the short-term leader", () => {
  const bars = {
    AAPL: [bar(10, 100), bar(13, 100.4), bar(16, 100.8)],
    NVDA: [bar(10, 150, "NVDA"), bar(13, 150.1, "NVDA"), bar(16, 150.05, "NVDA")]
  };
  const decisions = momentumMode.decide({
    bars,
    quotes: quotes({ AAPL: 100.8, NVDA: 150.05 }),
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    clock
  });
  assert.equal(decisions[0].action, "buy");
  assert.equal(decisions[0].symbol, "AAPL");
  assert.match(decisions[0].reason, /momentum/i);
});

test("day mode buys an opening-range breakout and flattens near the close", () => {
  const prices = [100, 101, 99.5, 100.5, 100.8, 101.3, 101.1, 101.5];
  const offsets = [0, 3, 6, 9, 12, 16, 18, 20];
  const bars = { AAPL: prices.map((price, index) => bar(offsets[index], price)) };
  const entry = dayMode.decide({
    bars,
    quotes: quotes({ AAPL: 101.5 }),
    positions: [],
    policy: { ...DEFAULT_RISK_POLICY, extendedHoursEnabled: false },
    clock
  });
  assert.equal(entry[0].action, "buy");
  assert.equal(entry[0].symbol, "AAPL");
  const flatten = dayMode.decide({
    bars,
    quotes: quotes({ AAPL: 101.5 }),
    positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 101.5 }],
    policy: { ...DEFAULT_RISK_POLICY, extendedHoursEnabled: false },
    clock: { date: "2026-12-21", minute: 956, early: false }
  });
  assert.equal(flatten[0].action, "sell");
  assert.match(flatten[0].reason, /seans/i);
});

function trendBars(days = 220, { start = 40, step = 0.35, volume = 1_000_000, lastVolume = 1_800_000 } = {}) {
  return Array.from({ length: days }, (_, index) => {
    const close = start + index * step;
    return {
      time: Date.parse("2026-03-01T00:00:00.000Z") + index * 86_400_000,
      open: close,
      high: close + 0.45,
      low: Math.max(0.5, close - 0.35),
      close,
      volume: index === days - 1 ? lastVolume : volume
    };
  });
}

test("trend following fails closed when daily history is too short", async () => {
  const { trendFollowingMode } = await import("../packages/core/modes/trend-following.mjs");
  const decisions = trendFollowingMode.decide({
    dailyBars: { NVDA: dailyBars(Array.from({ length: 80 }, (_, index) => 50 + index * 0.4)) },
    quotes: quotes({ NVDA: 82 }),
    positions: [],
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(decisions[0].action, "hold");
  assert.match(decisions[0].reason, /yeterli günlük mum yok|200/);
});

test("trend following buys an EMA-aligned Donchian continuation with RVOL", async () => {
  const { trendFollowingMode } = await import("../packages/core/modes/trend-following.mjs");
  const series = trendBars();
  const price = series.at(-1).close;
  const decisions = trendFollowingMode.decide({
    dailyBars: { NVDA: series },
    quotes: quotes({ NVDA: price }),
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    candidates: [{ symbol: "NVDA", score: 78 }]
  });
  assert.equal(decisions[0].action, "buy");
  assert.equal(decisions[0].symbol, "NVDA");
  assert.ok(decisions[0].stop < price);
  assert.ok(decisions[0].target > price);
  assert.match(decisions[0].reason, /Trend takibi/);
});

test("trend following holds an open trend and exits on trailing or EMA breakdown", async () => {
  const { trendFollowingMode } = await import("../packages/core/modes/trend-following.mjs");
  const series = trendBars();
  const price = series.at(-1).close;
  const holdDecisions = trendFollowingMode.decide({
    dailyBars: { NVDA: series },
    quotes: quotes({ NVDA: price }),
    positions: [{ symbol: "NVDA", quantity: 1, averageEntry: price - 4, stop: price - 12, target: price + 20 }],
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(holdDecisions[0].action, "hold");
  assert.match(holdDecisions[0].reason, /izleyen stop|EMA50/);

  const broken = series.map((bar, index) => index === series.length - 1
    ? { ...bar, close: bar.close - 18, low: bar.close - 18.4, high: bar.close - 17, price: bar.close - 18 }
    : bar);
  const exit = trendFollowingMode.decide({
    dailyBars: { NVDA: broken },
    quotes: quotes({ NVDA: broken.at(-1).close }),
    positions: [{ symbol: "NVDA", quantity: 1, averageEntry: price, stop: price - 8, target: price + 24 }],
    policy: DEFAULT_RISK_POLICY
  });
  assert.equal(exit[0].action, "sell");
  assert.match(exit[0].reason, /stop|Donchian|EMA50|trend/i);
});

test("swing mode buys an aligned pullback with ATR levels", async () => {
  const { swingMode } = await import("../packages/core/modes/swing.mjs");
  const closes = [
    ...Array.from({ length: 60 }, (_, index) => 50 + index * 0.5),
    ...Array.from({ length: 20 }, (_, index) => 79.2 + (index % 4) * 0.05)
  ];
  const series = dailyBars(closes, { range: 0.15 });
  const price = series.at(-1).close;
  const decisions = swingMode.decide({
    dailyBars: { NVDA: series },
    quotes: quotes({ NVDA: price }),
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    candidates: [{ symbol: "NVDA", score: 74 }]
  });
  assert.equal(decisions[0].action, "buy");
  assert.equal(decisions[0].symbol, "NVDA");
  assert.ok(decisions[0].stop < price);
  assert.ok(decisions[0].target > price);
  assert.match(decisions[0].reason, /Swing/);
});

test("sector mode rotates into the stronger liquid index or ETF", async () => {
  const { sectorMode } = await import("../packages/core/modes/sector.mjs");
  const spy = dailyBars(Array.from({ length: 70 }, (_, index) => 100 + index * 0.15), { range: 0.3 });
  const xlk = dailyBars(Array.from({ length: 70 }, (_, index) => 80 + index * 0.45), { range: 0.3 });
  const xle = dailyBars(Array.from({ length: 70 }, (_, index) => 90 - index * 0.1), { range: 0.3 });
  const decisions = sectorMode.decide({
    dailyBars: { SPY: spy, XLK: xlk, XLE: xle },
    quotes: quotes({ SPY: spy.at(-1).close, XLK: xlk.at(-1).close, XLE: xle.at(-1).close }),
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    regime: "risk_on"
  });
  assert.equal(decisions[0].action, "buy");
  assert.equal(decisions[0].symbol, "XLK");
  assert.match(decisions[0].reason, /Endeks \/ ETF/);
});
