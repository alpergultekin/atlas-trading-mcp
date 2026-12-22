import test from "node:test";
import assert from "node:assert/strict";
import { buildLocalCouncil, buildPaperStrategyProposal } from "../packages/core/council-engine.mjs";

test("local council reports portfolio count and position concentration", () => {
  const result = buildLocalCouncil({
    portfolio: { positions: [
      { symbol: "SOXL", positionValue: 750, currency: "USD" },
      { symbol: "AAPL", positionValue: 250, currency: "USD" }
    ] },
    portfolioConnected: true,
    quotes: { quotes: [{ symbol: "AAPL", price: 100, currency: "USD" }] },
    quotesConnected: true
  });
  assert.equal(result.length, 4);
  assert.match(result[0].detail, /2 pozisyon satırı/);
  assert.match(result[1].state, /75.0%/);
  assert.match(result[2].state, /1 görünür kotasyon/);
  assert.match(result[3].detail, /LLM çağrısı/);
});

test("local council marks stale or unavailable source data", () => {
  const stale = buildLocalCouncil({
    portfolio: { positions: [] },
    portfolioConnected: false,
    portfolioStale: true,
    quotes: { quotes: [] },
    quotesStale: true
  });
  assert.equal(stale[0].state, "Yakalama eski");
  assert.equal(stale[2].state, "Kotasyon eski");
});

test("local council suppresses concentration across mixed currencies", () => {
  const result = buildLocalCouncil({ portfolio: { positions: [
    { symbol: "AAA", positionValue: 100, currency: "USD" },
    { symbol: "BBB", positionValue: 100, currency: "TRY" }
  ] } });
  assert.equal(result[1].state, "Hesaplanamadı");
});

test("SOXL paper strategy does not open a position when quote data is stale or missing", () => {
  const plan = buildPaperStrategyProposal({
    quotes: { quotes: [{ symbol: "AAPL", price: 200, currency: "USD" }] },
    quotesConnected: false,
    quotesStale: true,
    capital: 100,
    maxOrderValue: 100,
    maxDailyLossPercent: 3,
    stopLossPercent: 3
  });
  assert.equal(plan.symbol, "SOXL");
  assert.equal(plan.mode, "paper");
  assert.equal(plan.canOpenPosition, false);
  assert.equal(plan.price, null);
  assert.match(plan.riskPolicy, /3.00 USD/);
});

test("SOXL paper strategy waits for trend history even when a fresh quote exists", () => {
  const plan = buildPaperStrategyProposal({
    quotes: { quotes: [{ symbol: "SOXL", price: 40, currency: "USD" }] },
    quotesConnected: true,
    quotesStale: false
  });
  assert.equal(plan.price, 40);
  assert.equal(plan.canOpenPosition, false);
  assert.match(plan.state, /sinyal geçmişi yok/);
  assert.match(plan.rationale, /günlük OHLC geçmişi yok/);
});
