import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RISK_SETTINGS,
  applyPaperOrder,
  createPaperAccount,
  evaluatePaperOrder,
  normalizeRiskSettings,
  triggerPaperStops
} from "../packages/core/paper-engine.mjs";

test("risk budget defaults to 100 USD and supports a user-selected 5000 USD budget", () => {
  assert.equal(normalizeRiskSettings().capital, 100);
  assert.deepEqual(normalizeRiskSettings({ capital: 5000, maxOrderValue: 5000, maxDailyLossPercent: 3, stopLossPercent: 3 }), {
    capital: 5000, maxOrderValue: 5000, maxDailyLossPercent: 3, stopLossPercent: 3
  });
});

test("rejects an order limit above the user's configured capital", () => {
  assert.throws(() => normalizeRiskSettings({ capital: 500, maxOrderValue: 501 }), /no greater than the capital limit/);
});

test("allows paper order within the configured order and cash limits", () => {
  const account = createPaperAccount(DEFAULT_RISK_SETTINGS);
  const result = evaluatePaperOrder({ side: "buy", symbol: "SOXL", quantity: 2, price: 40, account, settings: DEFAULT_RISK_SETTINGS, dailyLoss: 0 });
  assert.equal(result.allowed, true);
  assert.equal(result.orderValue, 80);
});

test("blocks paper order over budget and stops orders at the 3 percent daily loss limit", () => {
  const account = createPaperAccount(DEFAULT_RISK_SETTINGS);
  const overBudget = evaluatePaperOrder({ side: "buy", symbol: "SOXL", quantity: 3, price: 40, account, settings: DEFAULT_RISK_SETTINGS, dailyLoss: 0 });
  const lossLimit = evaluatePaperOrder({ side: "buy", symbol: "SOXL", quantity: 1, price: 40, account, settings: DEFAULT_RISK_SETTINGS, dailyLoss: 3 });
  assert.match(overBudget.errors.join(" "), /order limit/);
  assert.match(lossLimit.errors.join(" "), /daily loss limit/);
});

test("paper sell cannot exceed the held quantity and records realized loss", () => {
  const account = createPaperAccount({ ...DEFAULT_RISK_SETTINGS }, { cash: 20, positions: [{ symbol: "SOXL", quantity: 2, averageEntry: 40 }] });
  const tooMuch = evaluatePaperOrder({ side: "sell", symbol: "SOXL", quantity: 3, price: 39, account, dailyLoss: 0 });
  assert.equal(tooMuch.allowed, false);
  const sold = applyPaperOrder({ side: "sell", symbol: "SOXL", quantity: 1, price: 39, account });
  assert.equal(sold.trades[0].realizedPnl, -1);
  assert.equal(sold.positions[0].quantity, 1);
});

test("3 percent stop trigger closes the paper position only when an eligible quote is passed", () => {
  const account = createPaperAccount(DEFAULT_RISK_SETTINGS, { cash: 20, positions: [{ symbol: "SOXL", quantity: 2, averageEntry: 40 }] });
  const { account: unchanged, triggered: none } = triggerPaperStops({ account, quotes: [], settings: DEFAULT_RISK_SETTINGS });
  assert.equal(none.length, 0);
  assert.equal(unchanged.positions.length, 1);
  const { account: stopped, triggered } = triggerPaperStops({ account, quotes: [{ symbol: "SOXL", currency: "USD", price: 38.8 }], settings: DEFAULT_RISK_SETTINGS });
  assert.equal(triggered.length, 1);
  assert.equal(stopped.positions.length, 0);
  assert.equal(stopped.trades[0].realizedPnl, -2.4);
});

test("paper profits persist when a saved account is reloaded", () => {
  let account = createPaperAccount(DEFAULT_RISK_SETTINGS);
  assert.equal(account.cash, 100);
  account = applyPaperOrder({ side: "buy", symbol: "SOXL", quantity: 2, price: 40, account, settings: DEFAULT_RISK_SETTINGS });
  account = applyPaperOrder({ side: "sell", symbol: "SOXL", quantity: 2, price: 50, account, settings: DEFAULT_RISK_SETTINGS });
  assert.equal(account.cash, 120);
  const reloaded = createPaperAccount(DEFAULT_RISK_SETTINGS, JSON.parse(JSON.stringify(account)));
  assert.equal(reloaded.cash, 120);
  assert.equal(reloaded.positions.length, 0);
});

test("reloaded paper cash cannot be negative", () => {
  const reloaded = createPaperAccount(DEFAULT_RISK_SETTINGS, { cash: -12.5, positions: [], trades: [] });
  assert.equal(reloaded.cash, 0);
});
