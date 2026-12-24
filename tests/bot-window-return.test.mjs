import test from "node:test";
import assert from "node:assert/strict";
import { sleeveWindowReturn } from "../packages/core/bot-window-return.mjs";
import { resolvePerformancePeriod } from "../packages/core/performance-series.mjs";

const now = Date.parse("2026-12-24T12:00:00.000Z");

test("reconstructs 1d sleeve return from trades instead of wiping day-start equity", () => {
  const sleeve = {
    id: "sleeve-1",
    capital: 1000,
    equity: 1110,
    cash: 1110,
    startedAt: "2026-12-24T08:00:00.000Z",
    dayStartEquity: 1110,
    positions: [],
    trades: [
      { side: "sell", symbol: "AAPL", quantity: 1, price: 210, value: 210, realizedPnl: 110, at: "2026-12-24T10:00:00.000Z" },
      { side: "buy", symbol: "AAPL", quantity: 1, price: 100, value: 100, realizedPnl: 0, at: "2026-12-24T09:00:00.000Z" }
    ]
  };
  const result = sleeveWindowReturn({
    sleeve,
    spec: resolvePerformancePeriod("1d"),
    now
  });
  assert.equal(result.available, true);
  assert.equal(result.returnPct, 11);
  assert.notEqual(result.returnPct, 0);
});

test("uses sleeve-start return for 1w when the sleeve began inside the window", () => {
  const result = sleeveWindowReturn({
    sleeve: {
      capital: 1000,
      equity: 1010,
      startedAt: "2026-12-22T12:00:00.000Z",
      trades: [{ side: "buy", symbol: "AAPL", quantity: 1, price: 100, at: "2026-12-22T13:00:00.000Z" }],
      positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 100, lastPrice: 110, openedAt: "2026-12-22T13:00:00.000Z" }]
    },
    spec: resolvePerformancePeriod("1w"),
    now
  });
  assert.equal(result.available, true);
  assert.equal(result.returnPct, 1);
  assert.match(result.methodLabel, /Bot kovaları bu dönem içinde başladı · kova başlangıcından beri/);
});
