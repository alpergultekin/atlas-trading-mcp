import test from "node:test";
import assert from "node:assert/strict";
import { createMultiAssetPaperService, createMultiAssetPaperState, stepMultiAssetOrbPaper } from "../packages/core/multi-asset-orb-paper.mjs";

function quoteSnapshot(at, prices, source = "midas-atlas-visible-quote-table") {
  return { source, capturedAt: at, quotes: Object.entries(prices).map(([symbol, price]) => ({ symbol, market: "US", currency: "USD", price })) };
}
function step(state, at, prices, options = {}) {
  return stepMultiAssetOrbPaper(state, quoteSnapshot(at, prices), { now: Date.parse(at), ...options }).state;
}

test("multi-symbol ORB waits for an opening range, breakout, retest, and rising price samples", () => {
  let state = createMultiAssetPaperState({ capital: 100, maxOrderValue: 100, maxDailyLossPercent: 3, stopLossPercent: 3 });
  const samples = [
    ["2026-12-21T14:30:00.000Z", 100], ["2026-12-21T14:33:00.000Z", 101],
    ["2026-12-21T14:36:00.000Z", 99.5], ["2026-12-21T14:39:00.000Z", 100.5],
    ["2026-12-21T14:42:00.000Z", 100.8], ["2026-12-21T14:45:00.000Z", 101.3],
    ["2026-12-21T14:47:00.000Z", 101.1], ["2026-12-21T14:49:00.000Z", 101.5]
  ];
  for (const [at, price] of samples) state = step(state, at, { AAPL: price, NVDA: 150 });
  assert.equal(state.openPosition?.symbol, "AAPL");
  assert.equal(state.trades[0]?.side, "buy");
  assert.ok(state.openPosition.cost <= 100);
  assert.ok(state.openPosition.stop < state.openPosition.entryPrice);
  assert.ok(state.openPosition.target > state.openPosition.entryPrice);
  assert.equal(state.status, "AAPL sanal alış · Atlas ORB fiyat sinyali");
});

test("stale, foreign, and non-US quotes cannot produce paper trades", () => {
  const state = createMultiAssetPaperState();
  const at = "2026-12-21T14:49:00.000Z";
  const stale = stepMultiAssetOrbPaper(state, quoteSnapshot("2026-12-21T14:48:00.000Z", { AAPL: 100 }), { now: Date.parse(at) });
  assert.equal(stale.state.trades.length, 0);
  const foreign = stepMultiAssetOrbPaper(state, quoteSnapshot(at, { AAPL: 100 }, "untrusted-source"), { now: Date.parse(at) });
  assert.equal(foreign.state.trades.length, 0);
  const nonUs = stepMultiAssetOrbPaper(state, { ...quoteSnapshot(at, { AAPL: 100 }), quotes: [{ symbol: "AAPL", market: "BIST", currency: "TRY", price: 100 }] }, { now: Date.parse(at) });
  assert.equal(nonUs.state.trades.length, 0);
});

test("one shared $100 account keeps the daily stop budget across multiple symbols", () => {
  let state = createMultiAssetPaperState({ capital: 100, maxOrderValue: 100, maxDailyLossPercent: 3, stopLossPercent: 3 });
  const samples = [
    ["2026-12-21T14:30:00.000Z", 100], ["2026-12-21T14:33:00.000Z", 101],
    ["2026-12-21T14:36:00.000Z", 99.5], ["2026-12-21T14:39:00.000Z", 100.5],
    ["2026-12-21T14:42:00.000Z", 100.8], ["2026-12-21T14:45:00.000Z", 101.3],
    ["2026-12-21T14:47:00.000Z", 101.1], ["2026-12-21T14:49:00.000Z", 101.5]
  ];
  for (const [at, price] of samples) state = step(state, at, { AAPL: price, NVDA: 150 });
  const position = state.openPosition;
  assert.ok(position);
  const stopAt = new Date(Date.parse(samples.at(-1)[0]) + 30_000).toISOString();
  state = step(state, stopAt, { AAPL: position.stop - 0.01, NVDA: 150 });
  assert.equal(state.openPosition, null);
  assert.ok(state.dailyLoss <= 3.02);
  assert.ok(state.cash < 100);
  const later = new Date(Date.parse(stopAt) + 10_000).toISOString();
  const noBuy = step(state, later, { AAPL: 120, NVDA: 180 });
  assert.equal(noBuy.trades.filter(item => item.side === "buy").length, 1);
});

test("service persists the user's dashboard risk and only starts on fresh visible USD data", async () => {
  const memory = new Map();
  const reader = async (key, fallback) => memory.get(key) ?? fallback;
  const writer = async (key, value) => { memory.set(key, structuredClone(value)); };
  let at = "2026-12-21T14:00:00.000Z";
  const service = createMultiAssetPaperService({
    reader, writer,
    nowFn: () => Date.parse(at),
    loadVisibleQuotes: async () => ({ connected: true, stale: false, snapshot: quoteSnapshot(at, { AAPL: 100, NVDA: 150, MSFT: 300 }) })
  });
  const start = await service.start({ risk: { capital: 100, maxOrderValue: 100, maxDailyLossPercent: 3, stopLossPercent: 3 } });
  assert.equal(start.config.enabled, true);
  assert.equal(start.report.universe.length, 3);
  assert.equal((await service.status()).state.cash, 100);
  await assert.rejects(service.configure({ risk: { capital: 10_000, maxOrderValue: 2_000, maxDailyLossPercent: 3, stopLossPercent: 3 } }), /izleme açıkken/);
  await service.stopSession();
  assert.equal((await service.status()).config.enabled, false);
  const configured = await service.configure({ risk: { capital: 10_000, maxOrderValue: 2_000, maxDailyLossPercent: 3, stopLossPercent: 3 } });
  assert.equal(configured.config.risk.capital, 10_000);
  assert.equal(configured.config.risk.maxOrderValue, 2_000);
  assert.equal(configured.state.cash, 10_000);
  assert.equal(configured.report, null);
});
