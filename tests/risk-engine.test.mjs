import test from "node:test";
import assert from "node:assert/strict";
import { evaluatePaperOrder } from "../packages/core/risk-engine.mjs";

test("allows a valid paper order under configured limits", () => {
  const result = evaluatePaperOrder({ side: "buy", quantity: 2, price: 50, cash: 500, maxOrderValue: 150, dailyLoss: 0, maxDailyLoss: 25 });
  assert.equal(result.allowed, true);
  assert.equal(result.orderValue, 100);
});

test("blocks paper orders above configured position limits", () => {
  const result = evaluatePaperOrder({ side: "buy", quantity: 4, price: 50, cash: 500, maxOrderValue: 150, dailyLoss: 0, maxDailyLoss: 25 });
  assert.equal(result.allowed, false);
  assert.match(result.errors.join(" "), /position limit/);
});

test("blocks paper orders after the daily loss limit", () => {
  const result = evaluatePaperOrder({ side: "buy", quantity: 1, price: 50, cash: 500, maxOrderValue: 150, dailyLoss: 25, maxDailyLoss: 25 });
  assert.equal(result.allowed, false);
  assert.match(result.errors.join(" "), /loss limit/);
});

test("rejects unsupported sides and invalid quantities", () => {
  const result = evaluatePaperOrder({ side: "short", quantity: 0, price: 50, cash: 500, maxOrderValue: 150, dailyLoss: 0, maxDailyLoss: 25 });
  assert.equal(result.allowed, false);
});
