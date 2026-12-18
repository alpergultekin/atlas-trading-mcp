import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WATCHLIST, normalizeWatchlist, validateWatchlistEntry, WATCHLIST_LIMIT } from "../apps/dashboard/watchlist.mjs";

test("accepts user-added US stocks, ETFs, and BIST symbols", () => {
  assert.deepEqual(validateWatchlistEntry(" aapl ", "STOCK", "US"), {
    ok: true,
    entry: { symbol: "AAPL", assetType: "STOCK", market: "US" }
  });
  assert.equal(validateWatchlistEntry("THYAO", "STOCK", "BIST").ok, true);
  assert.equal(validateWatchlistEntry("SOXL", "ETF", "US").ok, true);
});

test("rejects unsafe or malformed symbols and unsupported choices", () => {
  assert.equal(validateWatchlistEntry("<img>", "STOCK", "US").ok, false);
  assert.equal(validateWatchlistEntry("AAPL", "INVALID", "US").ok, false);
  assert.equal(validateWatchlistEntry("AAPL", "STOCK", "UNKNOWN").ok, false);
});

test("migrates the earlier string-only list and retains user asset metadata", () => {
  assert.deepEqual(normalizeWatchlist(["soxl", "AAPL", { symbol: "THYAO", assetType: "STOCK", market: "BIST" }]), [
    { symbol: "SOXL", assetType: "ETF", market: "US" },
    { symbol: "AAPL", assetType: "OTHER", market: "US" },
    { symbol: "THYAO", assetType: "STOCK", market: "BIST" }
  ]);
});

test("removes invalid entries, deduplicates within a market, and enforces a bound", () => {
  const entries = normalizeWatchlist([
    { symbol: "AAPL", assetType: "STOCK", market: "US" },
    { symbol: "AAPL", assetType: "ETF", market: "US" },
    { symbol: "AAPL", assetType: "STOCK", market: "BIST" },
    ...Array.from({ length: WATCHLIST_LIMIT + 1 }, (_, index) => ({ symbol: `X${index}`, assetType: "OTHER", market: "US" }))
  ]);
  assert.equal(entries.filter(item => item.market === "US" && item.symbol === "AAPL").length, 1);
  assert.equal(entries.filter(item => item.market === "BIST" && item.symbol === "AAPL").length, 1);
  assert.equal(entries.length, WATCHLIST_LIMIT);
});

test("provides a typed initial ETF watchlist", () => {
  assert.equal(DEFAULT_WATCHLIST.every(item => item.assetType === "ETF" && item.market === "US"), true);
});
