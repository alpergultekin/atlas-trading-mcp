// Read-only price snapshots from Alpaca's free IEX feed. No trading endpoint is ever called.
// The key stays in the local data folder (alpaca.json) or the environment, never in the repository.
import { readResearchFile } from "./research-schedule.mjs";

export const ALPACA_CONFIG_FILE = "alpaca.json";
export const ALPACA_MAX_TRADE_AGE_MS = 120_000;
const SNAPSHOT_URL = "https://data.alpaca.markets/v2/stocks/snapshots";
const BATCH_SIZE = 100;
const TIMEOUT_MS = 6000;

export async function alpacaKeys({ env = process.env, reader = readResearchFile } = {}) {
  const saved = await reader(ALPACA_CONFIG_FILE, null);
  const keyId = String(env.APCA_API_KEY_ID || saved?.keyId || "").trim();
  const secretKey = String(env.APCA_API_SECRET_KEY || saved?.secretKey || "").trim();
  return keyId && secretKey ? { keyId, secretKey } : null;
}

// Returns only symbols with a recent IEX trade; an old print is not a current price.
export async function loadAlpacaQuotes(symbols, { now = Date.now(), fetcher = fetch, env, reader } = {}) {
  const keys = await alpacaKeys({ env, reader });
  const wanted = [...new Set((symbols || []).filter(symbol => /^[A-Z][A-Z.]{0,9}$/.test(symbol)))];
  if (!keys || !wanted.length) return [];
  const quotes = [];
  for (let start = 0; start < wanted.length; start += BATCH_SIZE) {
    const batch = wanted.slice(start, start + BATCH_SIZE);
    try {
      const response = await fetcher(`${SNAPSHOT_URL}?feed=iex&symbols=${encodeURIComponent(batch.join(","))}`, {
        headers: { "APCA-API-KEY-ID": keys.keyId, "APCA-API-SECRET-KEY": keys.secretKey },
        signal: AbortSignal.timeout(TIMEOUT_MS)
      });
      if (!response.ok) continue;
      const body = await response.json();
      const snapshots = body?.snapshots || body || {};
      for (const symbol of batch) {
        const trade = snapshots[symbol]?.latestTrade;
        const price = Number(trade?.p);
        const at = Date.parse(trade?.t);
        if (!(price > 0) || !Number.isFinite(at) || now - at > ALPACA_MAX_TRADE_AGE_MS) continue;
        quotes.push({ symbol, price, currency: "USD", market: "US", capturedAt: new Date(at).toISOString(), origin: "alpaca" });
      }
    } catch {
      // The other sources still serve these symbols.
    }
  }
  return quotes;
}
