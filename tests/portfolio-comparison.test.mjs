import test from "node:test";
import assert from "node:assert/strict";
import {
  compareBotToPortfolio,
  PORTFOLIO_COMPARISON_REASONS,
  TRY_SEPARATE_NOTE
} from "../packages/core/portfolio-comparison.mjs";

const now = Date.parse("2026-12-24T12:00:00.000Z");

function sleeve(overrides = {}) {
  return {
    id: "sleeve-1",
    name: "Kova 1",
    capital: 1000,
    equity: 1100,
    positions: [{ symbol: "AAPL" }],
    trades: [{ side: "buy" }, { side: "sell" }, { side: "stop" }],
    ...overrides
  };
}

function snapshot(positions, capturedAt = "2026-12-24T11:59:30.000Z") {
  return {
    schema: "atlas.portfolio-snapshot.v1",
    source: "midas-atlas-visible-table",
    capturedAt,
    receivedAt: capturedAt,
    positions
  };
}

const usdWinner = {
  symbol: "AAPL",
  quantity: 2,
  price: 120,
  currency: "USD",
  averageCost: 100,
  positionValue: 240
};

const usdLoser = {
  symbol: "NVDA",
  quantity: 1,
  price: 80,
  currency: "USD",
  averageCost: 100,
  positionValue: 80
};

const tryPosition = {
  symbol: "THYAO",
  quantity: 10,
  price: 300,
  currency: "TRY",
  averageCost: 250,
  positionValue: 3000
};

test("compares bot sleeve and total returns against USD portfolio only", () => {
  const result = compareBotToPortfolio({
    sleeves: [
      sleeve(),
      sleeve({ id: "sleeve-2", name: "Kova 2", capital: 1000, equity: 900, positions: [{ symbol: "MSFT" }], trades: [{ side: "buy" }] })
    ],
    activeSleeveId: "sleeve-1",
    combined: { totalCapital: 2000, totalEquity: 2000 },
    portfolio: { snapshot: snapshot([usdWinner, usdLoser, tryPosition]) },
    now
  });

  assert.equal(result.available, true);
  assert.equal(result.freshness, "fresh");
  assert.equal(result.stale, false);
  assert.equal(result.capturedAt, "2026-12-24T11:59:30.000Z");
  assert.equal(result.portfolio.currency, "USD");
  assert.equal(result.portfolio.costBasis, 300);
  assert.equal(result.portfolio.marketValue, 320);
  assert.equal(result.portfolio.unrealizedPnl, 20);
  assert.equal(result.portfolio.returnPct, 6.67);
  assert.equal(result.portfolio.openPositions, 2);
  assert.equal(result.portfolio.topWinner.symbol, "AAPL");
  assert.equal(result.portfolio.topLoser.symbol, "NVDA");
  assert.equal(result.tryPositionCount, 1);
  assert.equal(result.tryNote, TRY_SEPARATE_NOTE);
  assert.equal(result.sleeve.capital, 1000);
  assert.equal(result.sleeve.equity, 1100);
  assert.equal(result.sleeve.pnl, 100);
  assert.equal(result.sleeve.returnPct, 10);
  assert.equal(result.sleeve.openPositions, 1);
  assert.equal(result.sleeve.completedTrades, 2);
  assert.equal(result.total.capital, 2000);
  assert.equal(result.total.equity, 2000);
  assert.equal(result.total.returnPct, 0);
  assert.equal(result.total.completedTrades, 2);
  assert.equal(result.vsSleeve.alphaPctPoints, 3.33);
  assert.equal(result.vsSleeve.alphaLabel, "+3,33 puan");
  assert.match(result.vsSleeve.summary, /Bot \(Kova 1\) mevcut USD portföyünün %3,33 puan önünde/);
  assert.deepEqual(result.vsSleeve.commonSymbols, ["AAPL"]);
  assert.equal(result.vsTotal.alphaPctPoints, -6.67);
  assert.equal(result.vsTotal.alphaLabel, "-6,67 puan");
  assert.match(result.vsTotal.summary, /gerisinde/);
});

test("never adds TRY amounts into the USD comparison", () => {
  const result = compareBotToPortfolio({
    sleeves: [sleeve({ equity: 1000, trades: [] })],
    activeSleeveId: "sleeve-1",
    portfolio: { snapshot: snapshot([usdWinner, tryPosition]) },
    now
  });
  assert.equal(result.available, true);
  assert.equal(result.portfolio.marketValue, 240);
  assert.equal(result.portfolio.costBasis, 200);
  assert.equal(result.portfolio.openPositions, 1);
  assert.equal(result.tryNote, TRY_SEPARATE_NOTE);
  assert.equal(JSON.stringify(result.portfolio).includes("3000"), false);
  assert.equal(JSON.stringify(result.portfolio).includes("THYAO"), false);
});

test("fails closed when the Atlas portfolio snapshot is missing", () => {
  const result = compareBotToPortfolio({
    sleeves: [sleeve()],
    activeSleeveId: "sleeve-1",
    portfolio: { connected: false, snapshot: null },
    now
  });
  assert.equal(result.available, false);
  assert.equal(result.reason, PORTFOLIO_COMPARISON_REASONS.missing);
  assert.equal(result.portfolio, null);
  assert.equal(result.vsSleeve, null);
  assert.equal(result.freshness, "missing");
  assert.equal(result.capturedAt, null);
  assert.equal(result.sleeve.returnPct, 10);
});

test("fails closed when USD positions are empty", () => {
  const result = compareBotToPortfolio({
    sleeves: [sleeve()],
    portfolio: { snapshot: snapshot([tryPosition]) },
    now
  });
  assert.equal(result.available, false);
  assert.equal(result.reason, PORTFOLIO_COMPARISON_REASONS.emptyUsd);
  assert.equal(result.portfolio, null);
  assert.equal(result.tryNote, TRY_SEPARATE_NOTE);
  assert.equal(result.capturedAt, "2026-12-24T11:59:30.000Z");
});

test("fails closed when USD cost basis cannot be read", () => {
  const result = compareBotToPortfolio({
    sleeves: [sleeve()],
    portfolio: {
      snapshot: snapshot([{ ...usdWinner, averageCost: null }])
    },
    now
  });
  assert.equal(result.available, false);
  assert.equal(result.reason, PORTFOLIO_COMPARISON_REASONS.missingCost);
  assert.equal(result.portfolio, null);
  assert.equal(result.vsSleeve, null);
});

test("reports stale Atlas portfolio captures without inventing returns", () => {
  const result = compareBotToPortfolio({
    sleeves: [sleeve()],
    portfolio: { snapshot: snapshot([usdWinner], "2026-12-24T11:50:00.000Z") },
    now
  });
  assert.equal(result.available, true);
  assert.equal(result.stale, true);
  assert.equal(result.freshness, "stale");
  assert.equal(result.capturedAt, "2026-12-24T11:50:00.000Z");
  assert.equal(result.portfolio.returnPct, 20);
});
