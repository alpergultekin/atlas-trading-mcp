import test from "node:test";
import assert from "node:assert/strict";
import { parseAtlasVisibleQuotes } from "../packages/core/atlas-quote-parser.mjs";

const fixture = {
  schema: "atlas.visible-quotes.v1",
  pageOrigin: "https://atlas.getmidas.com",
  capturedAt: "2026-12-18T13:00:00.000Z",
  headers: ["Sembol", "Fiyat", "Değişim %", "Piyasa", "Para Birimi"],
  rows: [
    ["SOXL", "$43.11", "-2.31%", "NASDAQ", "USD"],
    ["THYAO", "₺318,50", "+1,20%", "BIST", "TRY"]
  ]
};

test("parses user-visible Atlas quote rows with market and currency", () => {
  const result = parseAtlasVisibleQuotes(fixture);
  assert.equal(result.schema, "atlas.quote-snapshot.v1");
  assert.equal(result.source, "midas-atlas-visible-watchlist");
  assert.equal(result.quotes[0].symbol, "SOXL");
  assert.equal(result.quotes[0].market, "US");
  assert.equal(result.quotes[0].price, 43.11);
  assert.equal(result.quotes[0].currency, "USD");
  assert.equal(result.quotes[0].change, -2.31);
  assert.equal(result.quotes[0].changeUnit, "percent");
  assert.equal(result.quotes[1].market, "BIST");
  assert.equal(result.quotes[1].currency, "TRY");
});

test("marks quote source timestamp as unavailable", () => {
  assert.equal(parseAtlasVisibleQuotes(fixture).sourceTimestamp, null);
});

test("rejects a non-Atlas origin", () => {
  assert.throws(() => parseAtlasVisibleQuotes({ ...fixture, pageOrigin: "https://example.com" }), /origin/);
});

test("rejects portfolio rows from the quote parser", () => {
  assert.throws(() => parseAtlasVisibleQuotes({
    ...fixture,
    headers: ["Varlık", "Adet", "Fiyat", "Pozisyon"],
    rows: [["SOXL", "3", "$43.11", "$129.33"]]
  }), /Portfolio columns/);
});

test("ignores malformed symbols, invalid prices, and duplicate rows", () => {
  const result = parseAtlasVisibleQuotes({
    ...fixture,
    rows: [
      fixture.rows[0],
      fixture.rows[0],
      ["BAD SYMBOL", "$2.00", "0%", "NASDAQ", "USD"],
      ["ZERO", "$0.00", "0%", "NASDAQ", "USD"]
    ]
  });
  assert.equal(result.quotes.length, 1);
  assert.equal(result.quotes[0].symbol, "SOXL");
});

test("fails closed when price or symbol headers are missing", () => {
  assert.throws(() => parseAtlasVisibleQuotes({ ...fixture, headers: ["Sembol", "Değişim %"] }), /Missing required quote column/);
});
