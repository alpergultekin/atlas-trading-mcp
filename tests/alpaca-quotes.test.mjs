import assert from "node:assert/strict";
import test from "node:test";
import { loadAlpacaQuotes } from "../packages/core/alpaca-quotes.mjs";

const now = Date.parse("2026-12-28T15:00:00.000Z");
const reader = async () => ({ keyId: "test-key", secretKey: "test-secret" });

test("without a key nothing is requested", async () => {
  const quotes = await loadAlpacaQuotes(["AAPL"], { env: {}, reader: async () => null, fetcher: async () => { throw new Error("called"); } });
  assert.deepEqual(quotes, []);
});

test("only recent IEX trades become quotes and the key goes in headers", async () => {
  let seen;
  const quotes = await loadAlpacaQuotes(["AAPL", "OLD", "NONE"], {
    now, env: {}, reader,
    fetcher: async (url, options) => {
      seen = { url, headers: options.headers };
      return { ok: true, json: async () => ({
        AAPL: { latestTrade: { p: 101.5, t: "2026-12-28T14:59:50Z" } },
        OLD: { latestTrade: { p: 9, t: "2026-12-28T14:00:00Z" } }
      }) };
    }
  });
  assert.deepEqual(quotes.map(quote => [quote.symbol, quote.price, quote.origin]), [["AAPL", 101.5, "alpaca"]]);
  assert.match(seen.url, /^https:\/\/data\.alpaca\.markets\/v2\/stocks\/snapshots\?feed=iex/);
  assert.equal(seen.url.includes("test-secret"), false);
  assert.equal(seen.headers["APCA-API-SECRET-KEY"], "test-secret");
});
