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
  assert.match(result.methodLabel, /1 USD hissenin 1 Hafta ağırlıklı fiyat getirisi/);
  assert.equal(result.portfolio.returnPct, 5);
  assert.equal(result.sleeve.returnPct, 8);
  assert.equal(JSON.stringify(result.portfolio).includes("THYAO"), false);
  assert.equal(JSON.stringify(result.portfolio).includes("3000"), false);
});

test("uses Atlas daily dollar PnL for 1d instead of treating dollars as percent", () => {
  const ant = {
    symbol: "ANT",
    quantity: 15.2,
    price: 152.92,
    currency: "USD",
    averageCost: 97.1,
    positionValue: 2324.4,
    dailyReturn: 30.75,
    dailyPnl: 30.75
  };
  const soxl = {
    symbol: "SOXL",
    quantity: 50,
    price: 42.6058,
    currency: "USD",
    averageCost: 40,
    positionValue: 2130.29,
    dailyReturn: -32.41,
    dailyPnl: -32.41
  };
  const result = compareBotToPortfolio({
    sleeves: [sleeve({
      equity: 1100,
      dayStartEquity: 1000,
      ledger: { dayStartEquity: 1000, date: "2026-12-24" }
    })],
    portfolio: { snapshot: snapshot([ant, soxl, tryPosition]) },
    now,
    period: "1d",
    series: { bot: [], portfolio: [] }
  });
  assert.equal(result.available, true);
  assert.equal(result.period, "1d");
  assert.equal(result.portfolio.topWinner.symbol, "ANT");
  assert.equal(result.portfolio.topWinner.periodReturnPct, 1.34);
  assert.notEqual(result.portfolio.topWinner.periodReturnPct, 30.75);
  assert.equal(result.portfolio.topLoser.symbol, "SOXL");
  assert.equal(result.portfolio.positions.find(row => row.symbol === "ANT").dailyReturnPct, 1.34);
  assert.equal(JSON.stringify(result.portfolio).includes("THYAO"), false);
  assert.match(result.highlightsLabel, /1 Gün öne çıkanları/);
});

test("ranks period leaders by selected-period percent and uses history for 1w", () => {
  const day = 86_400_000;
  const end = Date.parse("2026-12-24T20:00:00.000Z");
  const bars = closes => closes.map((close, index) => ({
    time: end - (closes.length - 1 - index) * day,
    close,
    adjusted: close
  }));
  const history = {
    ANT: bars([100, 102, 104, 106, 108, 110]),
    NBIS: bars([80, 78, 76, 74, 72, 70]),
    SOXL: bars([40, 40.2, 40.4, 40.6, 40.8, 41.2])
  };
  const positions = [
    { symbol: "ANT", quantity: 10, price: 110, currency: "USD", averageCost: 50, positionValue: 1100, dailyReturn: 50 },
    { symbol: "NBIS", quantity: 10, price: 70, currency: "USD", averageCost: 90, positionValue: 700, dailyReturn: -50 },
    { symbol: "SOXL", quantity: 2, price: 41.2, currency: "USD", averageCost: 40, positionValue: 82.4, dailyReturn: 0.4 },
    tryPosition
  ];
  const series = {
    bot: [
      { at: "2026-12-17T12:00:00.000Z", sleeves: { "sleeve-1": { equity: 1000, capital: 1000 } }, totalEquity: 1000, totalCapital: 1000 },
      { at: "2026-12-24T12:00:00.000Z", sleeves: { "sleeve-1": { equity: 1080, capital: 1000 } }, totalEquity: 1080, totalCapital: 1000 }
    ],
    portfolio: []
  };
  const week = compareBotToPortfolio({
    sleeves: [sleeve({ equity: 1080 })],
    portfolio: { snapshot: snapshot(positions) },
    now,
    period: "1w",
    series,
    dailyHistory: history
  });
  assert.equal(week.available, true);
  assert.equal(week.method, "history_prices");
  assert.match(week.methodLabel, /Mevcut 3 USD hissenin 1 Hafta ağırlıklı fiyat getirisi/);
  assert.equal(week.portfolio.topWinner.symbol, "ANT");
  assert.equal(week.portfolio.topLoser.symbol, "NBIS");
  assert.equal(week.portfolio.topWinner.periodReturnPct, 10);
  assert.equal(week.portfolio.topLoser.periodReturnPct, -12.5);
  assert.notEqual(week.portfolio.topWinner.symbol, "SOXL");
  assert.match(week.highlightsLabel, /1 Hafta öne çıkanları/);
  assert.equal(JSON.stringify(week.portfolio).includes("THYAO"), false);

  const cost = compareBotToPortfolio({
    sleeves: [sleeve()],
    portfolio: { snapshot: snapshot(positions) },
    now,
    period: "since_cost"
  });
  assert.equal(cost.portfolio.topWinner.symbol, "ANT");
  assert.equal(cost.highlightsLabel, "Maliyet bazlı öne çıkanlar");
  assert.equal(Number.isFinite(cost.portfolio.topWinner.periodReturnPct), true);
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
