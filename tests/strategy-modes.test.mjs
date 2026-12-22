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

test("strategy registry exposes six modes and keeps three marked coming soon", () => {
  const modes = listStrategyModes();
  assert.deepEqual(modes.map(mode => mode.id), ["day", "breakout", "momentum", "swing", "trend_following", "sector"]);
  assert.equal(modes.filter(mode => mode.active).length, 3);
  assert.equal(modes.filter(mode => mode.comingSoon).length, 3);
  assert.throws(() => resolveActiveMode("swing"), /yakında/);
  assert.equal(resolveActiveMode("momentum").id, "momentum");
});

test("breakout mode buys after opening-range breakout and retest", () => {
  const prices = [100, 101, 99.5, 100.5, 100.8, 101.3, 101.1, 101.5];
  const offsets = [0, 3, 6, 9, 12, 16, 18, 20];
  const bars = { AAPL: prices.map((price, index) => bar(offsets[index], price)), NVDA: prices.map((price, index) => bar(offsets[index], 150, "NVDA")) };
  const decisions = breakoutMode.decide({
    bars,
    quotes: quotes({ AAPL: 101.5, NVDA: 150 }),
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    clock
  });
  assert.equal(decisions[0].action, "buy");
  assert.equal(decisions[0].symbol, "AAPL");
  assert.match(decisions[0].reason, /kırılım/i);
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
    policy: DEFAULT_RISK_POLICY,
    clock
  });
  assert.equal(entry[0].action, "buy");
  assert.equal(entry[0].symbol, "AAPL");
  const flatten = dayMode.decide({
    bars,
    quotes: quotes({ AAPL: 101.5 }),
    positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 101.5 }],
    policy: DEFAULT_RISK_POLICY,
    clock: { date: "2026-12-21", minute: 956, early: false }
  });
  assert.equal(flatten[0].action, "sell");
  assert.match(flatten[0].reason, /seans/i);
});

test("coming soon modes only emit hold decisions", async () => {
  const { swingMode } = await import("../packages/core/modes/coming-soon.mjs");
  const decisions = swingMode.decide({});
  assert.equal(decisions[0].action, "hold");
  assert.match(decisions[0].reason, /yakında/);
});
