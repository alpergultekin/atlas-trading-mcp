import test from "node:test";
import assert from "node:assert/strict";
import {
  appendBotPoint,
  appendPortfolioPoint,
  botSeriesPoint,
  emptyPerformanceSeries,
  portfolioSeriesPoint,
  prunePerformanceSeries,
  recordPerformanceSeries,
  snapshotWindowReturn,
  usdPortfolioTotals,
  positionDailyReturnPct,
  usdDailyPnlReturn,
  weightedUsdHistoryReturn,
  weightedUsdHourlyReturn,
  weightedUsdPeriodChange,
  snapshotSpanReturn
} from "../packages/core/performance-series.mjs";

const now = Date.parse("2026-12-24T12:00:00.000Z");

test("records USD portfolio totals and ignores TRY amounts", () => {
  const totals = usdPortfolioTotals([
    { symbol: "AAPL", currency: "USD", quantity: 2, price: 120, averageCost: 100, positionValue: 240 },
    { symbol: "THYAO", currency: "TRY", quantity: 10, price: 300, averageCost: 250, positionValue: 3000 }
  ]);
  assert.equal(totals.marketValue, 240);
  assert.equal(totals.costBasis, 200);
  assert.equal(totals.positionCount, 1);
  const point = portfolioSeriesPoint({
    capturedAt: "2026-12-24T11:59:30.000Z",
    positions: [
      { symbol: "AAPL", currency: "USD", quantity: 2, price: 120, averageCost: 100, positionValue: 240 },
      { symbol: "THYAO", currency: "TRY", quantity: 10, price: 300, averageCost: 250, positionValue: 3000 }
    ]
  }, now);
  assert.equal(point.marketValue, 240);
  assert.equal(JSON.stringify(point).includes("3000"), false);
});

test("deduplicates bot and portfolio points and stays bounded", () => {
  let series = emptyPerformanceSeries();
  const bot = botSeriesPoint({
    sleeves: [{ id: "sleeve-1", equity: 1000, capital: 1000 }],
    combined: { totalEquity: 1000, totalCapital: 1000 },
    now
  });
  series = appendBotPoint(series, bot, now);
  series = appendBotPoint(series, { ...bot, at: "2026-12-24T12:00:20.000Z" }, now + 20_000);
  assert.equal(series.bot.length, 1);
  series = appendBotPoint(series, { ...bot, at: "2026-12-24T12:02:00.000Z", totalEquity: 1010, sleeves: { "sleeve-1": { equity: 1010, capital: 1000 } } }, now + 120_000);
  assert.equal(series.bot.length, 2);

  const portfolio = {
    at: "2026-12-24T11:59:30.000Z",
    capturedAt: "2026-12-24T11:59:30.000Z",
    marketValue: 240,
    costBasis: 200,
    currency: "USD"
  };
  series = appendPortfolioPoint(series, portfolio, now);
  series = appendPortfolioPoint(series, portfolio, now);
  assert.equal(series.portfolio.length, 1);

  series.bot.push({ at: "2026-10-01T12:00:00.000Z", sleeves: {}, totalEquity: 900, totalCapital: 1000 });
  series = prunePerformanceSeries(series, now);
  assert.equal(series.bot.some(point => point.at.startsWith("2026-10-01")), false);
});

test("records fresh portfolio snapshots and current bot equity", () => {
  const series = recordPerformanceSeries(emptyPerformanceSeries(), {
    sleeves: [{ id: "sleeve-1", equity: 1100, capital: 1000 }],
    combined: { totalEquity: 1100, totalCapital: 1000 },
    portfolioSnapshot: {
      capturedAt: "2026-12-24T11:59:30.000Z",
      positions: [{ symbol: "AAPL", currency: "USD", quantity: 2, price: 120, averageCost: 100, positionValue: 240 }]
    },
    portfolioFresh: true,
    now
  });
  assert.equal(series.bot.length, 1);
  assert.equal(series.bot[0].sleeves["sleeve-1"].equity, 1100);
  assert.equal(series.portfolio.length, 1);
  const stale = recordPerformanceSeries(series, {
    sleeves: [{ id: "sleeve-1", equity: 1100, capital: 1000 }],
    portfolioSnapshot: {
      capturedAt: "2026-12-24T11:40:00.000Z",
      positions: [{ symbol: "AAPL", currency: "USD", quantity: 2, price: 120, averageCost: 100, positionValue: 240 }]
    },
    portfolioFresh: false,
    now
  });
  assert.equal(stale.portfolio.length, 1);
});

test("computes snapshot window returns only when history covers the period", () => {
  const points = [
    { at: "2026-12-23T12:00:00.000Z", marketValue: 200 },
    { at: "2026-12-24T12:00:00.000Z", marketValue: 220 }
  ];
  const covered = snapshotWindowReturn(points, point => point.marketValue, now, 24 * 60 * 60 * 1000);
  assert.equal(covered.available, true);
  assert.equal(covered.returnPct, 10);
  const missing = snapshotWindowReturn(points.slice(1), point => point.marketValue, now, 24 * 60 * 60 * 1000);
  assert.equal(missing.available, false);
});

test("weighted change requires every USD symbol and never uses TRY quotes", () => {
  const positions = [
    { symbol: "AAPL", currency: "USD", quantity: 2, price: 120, positionValue: 240 },
    { symbol: "NVDA", currency: "USD", quantity: 1, price: 80, positionValue: 80 },
    { symbol: "THYAO", currency: "TRY", quantity: 10, price: 300, positionValue: 3000 }
  ];
  const missing = weightedUsdPeriodChange({
    positions,
    quotes: { quotes: [{ symbol: "AAPL", currency: "USD", market: "US", returns: { "1W": 4 } }] },
    period: "1w"
  });
  assert.equal(missing, null);
  const weighted = weightedUsdPeriodChange({
    positions,
    quotes: {
      quotes: [
        { symbol: "AAPL", currency: "USD", market: "US", returns: { "1W": 4 } },
        { symbol: "NVDA", currency: "USD", market: "US", returns: { "1W": 8 } },
        { symbol: "THYAO", currency: "TRY", market: "BIST", returns: { "1W": 50 } }
      ]
    },
    period: "1w"
  });
  assert.equal(weighted.returnPct, 4.97);
  assert.equal(weighted.pnl, 15.16);
  assert.match(weighted.methodLabel, /2 USD hissenin 1 Hafta ağırlıklı fiyat getirisi/);
});

test("converts Atlas daily dollar PnL into a true 1d percent", () => {
  const ant = { symbol: "ANT", currency: "USD", quantity: 15.2, price: 152.92, positionValue: 2324.4, dailyReturn: 30.75, dailyPnl: 30.75 };
  assert.equal(positionDailyReturnPct(ant), 1.34);
  assert.notEqual(positionDailyReturnPct(ant), 30.75);
  const soxl = { symbol: "SOXL", currency: "USD", quantity: 50, price: 42.61, positionValue: 2130.29, dailyReturn: -32.41, dailyPnl: -32.41 };
  const daily = usdDailyPnlReturn([ant, soxl]);
  const prev = (2324.4 - 30.75) + (2130.29 - (-32.41));
  const pnl = 30.75 - 32.41;
  assert.equal(daily.pnl, -1.66);
  assert.equal(daily.returnPct, Math.round((pnl / prev) * 10000) / 100);
  assert.equal(daily.positions[0].periodReturnPct, 1.34);
});

test("computes weighted 1d 1w and 1m returns from daily closes", () => {
  const day = 86_400_000;
  const end = Date.parse("2026-12-24T20:00:00.000Z");
  const bars = (start, step) => Array.from({ length: 30 }, (_, index) => {
    const close = start + index * step;
    return { time: end - (29 - index) * day, close, adjusted: close };
  });
  const history = {
    ANT: bars(100, 1),
    SOXL: bars(50, -0.2)
  };
  const positions = [
    { symbol: "ANT", currency: "USD", quantity: 10, price: 129, positionValue: 1290 },
    { symbol: "SOXL", currency: "USD", quantity: 10, price: 44.2, positionValue: 442 },
    { symbol: "THYAO", currency: "TRY", quantity: 10, price: 300, positionValue: 3000 }
  ];
  const oneDay = weightedUsdHistoryReturn({ positions, dailyHistory: history, period: "1d" });
  const oneWeek = weightedUsdHistoryReturn({ positions, dailyHistory: history, period: "1w" });
  const oneMonth = weightedUsdHistoryReturn({ positions, dailyHistory: history, period: "1m" });
  assert.equal(oneDay.positions.find(row => row.symbol === "ANT").periodReturnPct, 0.78);
  assert.equal(oneWeek.positions.find(row => row.symbol === "ANT").startPrice, 124);
  assert.equal(oneMonth.positions.find(row => row.symbol === "ANT").startPrice, 108);
  const liveDay = weightedUsdHistoryReturn({
    positions: [{ symbol: "ANT", currency: "USD", quantity: 10, price: 152.91, positionValue: 1529.1 }],
    dailyHistory: { ANT: [
      { time: end - 2 * day, close: 148.5, adjusted: 148.5 },
      { time: end - day, close: 137.85, adjusted: 137.85 }
    ] },
    period: "1d"
  });
  assert.equal(liveDay.positions[0].startPrice, 137.85);
  assert.equal(liveDay.positions[0].endPrice, 152.91);
  assert.equal(liveDay.positions[0].periodReturnPct, 10.92);
  assert.equal(JSON.stringify(oneDay).includes("THYAO"), false);
  assert.match(oneWeek.methodLabel, /Mevcut 2 USD hissenin 1 Hafta ağırlıklı fiyat getirisi/);
  const missing = weightedUsdHistoryReturn({
    positions,
    dailyHistory: { ANT: history.ANT },
    period: "1w"
  });
  assert.equal(missing, null);
});

test("computes 24h span and hourly weighted returns from real bars", () => {
  const span = snapshotSpanReturn([
    { at: "2026-12-23T16:00:00.000Z", marketValue: 200 },
    { at: "2026-12-24T12:00:00.000Z", marketValue: 220 }
  ], point => point.marketValue, 20 * 60 * 60 * 1000);
  assert.equal(span.available, true);
  assert.equal(span.returnPct, 10);
  const hour = 60 * 60 * 1000;
  const hourly = weightedUsdHourlyReturn({
    positions: [
      { symbol: "AAPL", currency: "USD", quantity: 2, price: 120, positionValue: 240 },
      { symbol: "THYAO", currency: "TRY", quantity: 10, price: 300, positionValue: 3000 }
    ],
    hourlyHistory: {
      AAPL: [
        { time: now - 26 * hour, close: 100 },
        { time: now - 24 * hour, close: 110 },
        { time: now - hour, close: 118 }
      ]
    },
    now
  });
  assert.equal(hourly.positions[0].startPrice, 110);
  assert.equal(hourly.positions[0].endPrice, 120);
  assert.equal(hourly.returnPct, 9.09);
  assert.equal(JSON.stringify(hourly).includes("THYAO"), false);
});
