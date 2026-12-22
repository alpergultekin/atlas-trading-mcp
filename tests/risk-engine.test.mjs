import test from "node:test";
import assert from "node:assert/strict";
import { createPaperAccount, evaluatePaperOrder } from "../packages/core/paper-engine.mjs";

const settings = { capital: 500, maxOrderValue: 150, maxDailyLossPercent: 5, stopLossPercent: 3 };

test("allows a valid paper order under configured limits", () => {
  const account = createPaperAccount(settings);
  const result = evaluatePaperOrder({ side: "buy", symbol: "SOXL", quantity: 2, price: 50, account, settings, dailyLoss: 0 });
  assert.equal(result.allowed, true);
  assert.equal(result.orderValue, 100);
});

test("blocks paper orders above configured position limits", () => {
  const account = createPaperAccount(settings);
  const result = evaluatePaperOrder({ side: "buy", symbol: "SOXL", quantity: 4, price: 50, account, settings, dailyLoss: 0 });
  assert.equal(result.allowed, false);
  assert.match(result.errors.join(" "), /order limit/);
});

test("blocks paper orders after the daily loss limit", () => {
  const account = createPaperAccount(settings);
  const result = evaluatePaperOrder({ side: "buy", symbol: "SOXL", quantity: 1, price: 50, account, settings, dailyLoss: 25 });
  assert.equal(result.allowed, false);
  assert.match(result.errors.join(" "), /loss limit/);
});

test("rejects unsupported sides and invalid quantities", () => {
  const account = createPaperAccount(settings);
  const result = evaluatePaperOrder({ side: "short", symbol: "SOXL", quantity: 0, price: 50, account, settings, dailyLoss: 0 });
  assert.equal(result.allowed, false);
});
