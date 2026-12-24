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
  assert.equal(result.period, "since_cost");
  assert.equal(result.periodLabel, "Maliyet bazlı");
  assert.match(result.methodLabel, /Maliyet bazlı/);
});

test("labels since-cost returns and lists every sleeve plus the total", () => {
  const result = compareBotToPortfolio({
    sleeves: [
      sleeve({ mode: "swing", modeLabel: "Swing" }),
      sleeve({ id: "sleeve-2", name: "Kova 2", mode: "momentum", modeLabel: "Momentum", capital: 1000, equity: 900, positions: [{ symbol: "MSFT" }], trades: [{ side: "buy" }] })
    ],
    activeSleeveId: "sleeve-1",
    combined: { totalCapital: 2000, totalEquity: 2000 },
    portfolio: { snapshot: snapshot([usdWinner, usdLoser, tryPosition]) },
    now
  });
  assert.equal(result.available, true);
  assert.equal(result.period, "since_cost");
  assert.equal(result.sleeves.length, 2);
  assert.equal(result.sleeves[0].name, "Kova 1");
  assert.equal(result.sleeves[0].modeLabel, "Swing");
  assert.equal(result.sleeves[1].name, "Kova 2");
  assert.equal(result.sleeves[1].modeLabel, "Momentum");
  assert.equal(result.sleeves[0].returnPct, 10);
  assert.equal(result.sleeves[1].returnPct, -10);
  assert.equal(result.total.returnPct, 0);
  assert.equal(result.vsSleeves.length, 2);
  assert.equal(result.vsSleeves[0].alphaPctPoints, 3.33);
  assert.equal(JSON.stringify(result.portfolio).includes("THYAO"), false);
});

test("computes 24h returns from recorded snapshots and fails closed without history", () => {
  const missing = compareBotToPortfolio({
    sleeves: [sleeve()],
    portfolio: { snapshot: snapshot([usdWinner]) },
    now,
    period: "24h",
    series: { bot: [], portfolio: [] }
  });
  assert.equal(missing.available, false);
  assert.match(missing.reason, /Son 24 saat karşılaştırması için henüz yeterli geçmiş birikmedi/);
  assert.equal(missing.period, "24h");
  assert.equal(missing.vsSleeve, null);

  const series = {
    bot: [
      { at: "2026-12-23T12:00:00.000Z", sleeves: { "sleeve-1": { equity: 1000, capital: 1000 } }, totalEquity: 1000, totalCapital: 1000 },
      { at: "2026-12-24T12:00:00.000Z", sleeves: { "sleeve-1": { equity: 1100, capital: 1000 } }, totalEquity: 1100, totalCapital: 1000 }
    ],
    portfolio: [
      { at: "2026-12-23T12:00:00.000Z", capturedAt: "2026-12-23T12:00:00.000Z", marketValue: 200, costBasis: 200, currency: "USD" },
      { at: "2026-12-24T11:59:30.000Z", capturedAt: "2026-12-24T11:59:30.000Z", marketValue: 240, costBasis: 200, currency: "USD" }
    ]
  };
  const result = compareBotToPortfolio({
    sleeves: [sleeve()],
    portfolio: { snapshot: snapshot([usdWinner]) },
    now,
    period: "24h",
    series
  });
  assert.equal(result.available, true);
  assert.equal(result.periodLabel, "Son 24 saat");
  assert.equal(result.method, "snapshots");
  assert.equal(result.sleeve.returnPct, 10);
  assert.equal(result.sleeve.pnl, 100);
  assert.equal(result.portfolio.returnPct, 20);
  assert.equal(result.vsSleeve.alphaPctPoints, -10);
  assert.equal(result.windowStart, "2026-12-23T12:00:00.000Z");
  assert.match(result.windowLabel, /2026/);
});

test("uses weighted 1W quote change only with an honest method label", () => {
  const series = {
    bot: [
      { at: "2026-12-17T12:00:00.000Z", sleeves: { "sleeve-1": { equity: 1000, capital: 1000 } }, totalEquity: 1000, totalCapital: 1000 },
      { at: "2026-12-24T12:00:00.000Z", sleeves: { "sleeve-1": { equity: 1080, capital: 1000 } }, totalEquity: 1080, totalCapital: 1000 }
    ],
    portfolio: [
      { at: "2026-12-24T11:59:30.000Z", capturedAt: "2026-12-24T11:59:30.000Z", marketValue: 240, costBasis: 200, currency: "USD" }
    ]
  };
  const result = compareBotToPortfolio({
    sleeves: [sleeve({ equity: 1080 })],
    portfolio: { snapshot: snapshot([usdWinner, tryPosition]) },
    now,
    period: "1w",
    series,
    quotes: {
      snapshot: {
        quotes: [
          { symbol: "AAPL", currency: "USD", market: "US", price: 120, returns: { "1W": 5 } },
          { symbol: "THYAO", currency: "TRY", market: "BIST", price: 300, returns: { "1W": 40 } }
        ]
      }
    }
  });
  assert.equal(result.available, true);
  assert.equal(result.period, "1w");
  assert.equal(result.method, "weighted_change");
  assert.match(result.methodLabel, /Mevcut USD hisselerin ağırlıklı 1H değişimi/);
  assert.equal(result.portfolio.returnPct, 5);
  assert.equal(result.sleeve.returnPct, 8);
  assert.equal(JSON.stringify(result.portfolio).includes("THYAO"), false);
  assert.equal(JSON.stringify(result.portfolio).includes("3000"), false);
});

test("does not silently fall back to since-cost when 1M history is missing", () => {
  const result = compareBotToPortfolio({
    sleeves: [sleeve()],
    portfolio: { snapshot: snapshot([usdWinner]) },
    now,
    period: "1m",
    series: {
      bot: [{ at: "2026-12-24T11:00:00.000Z", sleeves: { "sleeve-1": { equity: 1100 } }, totalEquity: 1100 }],
      portfolio: [{ at: "2026-12-24T11:00:00.000Z", capturedAt: "2026-12-24T11:00:00.000Z", marketValue: 240, currency: "USD" }]
    }
  });
  assert.equal(result.available, false);
  assert.match(result.reason, /1 Ay karşılaştırması için henüz yeterli geçmiş birikmedi/);
  assert.match(result.reason, /İlk kayıt:/);
  assert.notEqual(result.portfolio?.returnPct, 20);
});
