import assert from "node:assert/strict";
import test from "node:test";
import { filledQuantity, notificationConfirmsFill, portfolioBaseline } from "../packages/core/live-fill-reconcile.mjs";

function portfolio(rows, capturedAt = "2026-12-24T12:01:00.000Z", stale = false) {
  return { connected: !stale, stale, snapshot: { capturedAt, positions: Object.entries(rows).map(([symbol, quantity]) => ({ symbol, quantity, currency: "USD" })) } };
}

const order = (side, before) => ({
  symbol: "SOXL", side, status: "submitted", quantity: 0.5, notionalUsd: 20, expectedPrice: 40,
  completedAt: "2026-12-24T12:00:00.000Z",
  baseline: portfolioBaseline(portfolio(before), "SOXL")
});

test("a matching quantity change in a newer snapshot confirms a buy and a sell", () => {
  assert.equal(filledQuantity(order("buy", { AAPL: 1 }), portfolio({ AAPL: 1, SOXL: 0.4994 })), 0.4994);
  assert.equal(filledQuantity(order("sell", { AAPL: 1, SOXL: 2 }), portfolio({ AAPL: 1, SOXL: 1.5 })), 0.5);
  assert.equal(filledQuantity(order("sell", { AAPL: 1, SOXL: 0.5 }), portfolio({ AAPL: 1 })), 0.5);
});

test("unclear evidence never confirms a fill", () => {
  const buy = order("buy", { AAPL: 1 });
  assert.equal(filledQuantity(buy, portfolio({ AAPL: 1 })), null);
  assert.equal(filledQuantity(buy, portfolio({ SOXL: 8 })), null);
  assert.equal(filledQuantity(buy, portfolio({ SOXL: 0.5 }, "2026-12-24T11:59:00.000Z")), null);
  assert.equal(filledQuantity(buy, portfolio({ SOXL: 0.5 }, "2026-12-24T12:01:00.000Z", true)), null);
  // Several rows missing at once looks like a partly rendered table, not a sale.
  assert.equal(filledQuantity(order("sell", { AAPL: 1, NVDA: 1, SOXL: 0.5 }), portfolio({ AAPL: 1 })), null);
  assert.equal(portfolioBaseline({ connected: false, snapshot: null }, "SOXL"), null);
});

test("a fill notification must match symbol, side, limit price and order time", () => {
  const placed = new Date(2026, 11, 24, 15, 3, 20).toISOString();
  const order = { symbol: "SOXL", side: "buy", status: "submitted", limitPrice: 40.04, claimedAt: placed, completedAt: placed };
  const text = "24 Aralık 15:03 tarihinde $40.04 fiyattan verdiğin SOXL limit alış emrin gerçekleşti.";
  assert.equal(notificationConfirmsFill(order, [text]), true);
  assert.equal(notificationConfirmsFill({ ...order, side: "sell" }, [text]), false);
  assert.equal(notificationConfirmsFill({ ...order, side: "sell" }, [text.replace("alış", "satış")]), true);
  assert.equal(notificationConfirmsFill({ ...order, symbol: "SOX" }, [text]), false);
  assert.equal(notificationConfirmsFill({ ...order, limitPrice: 40.05 }, [text]), false);
  assert.equal(notificationConfirmsFill(order, [text.replace("15:03", "14:36")]), false);
  assert.equal(notificationConfirmsFill({ ...order, limitPrice: null }, [text]), false);
});

test("the real Atlas sell notification is recognised", () => {
  const placed = new Date(2026, 11, 18, 18, 18, 5).toISOString();
  const order = { symbol: "MUU", side: "sell", status: "submitted", limitPrice: 13.77, claimedAt: placed, completedAt: placed };
  const text = "18 Aralık 18:18 tarihinde $13.77 fiyattan verdiğin MUU limit satış emrin gerçekleşti.";
  assert.equal(notificationConfirmsFill(order, [text]), true);
});
