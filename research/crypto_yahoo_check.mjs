// Finds the Yahoo Finance ticker of every coin in atlas-coins.json, then replays the panic rule on the liquid ones.
//
//   node research/crypto_yahoo_check.mjs [output.json] [coin ...]
//
// Yahoo gives a coin whose code was already taken a numbered ticker (SUI is SUI20947-USD), and the plain ticker is then
// another coin. So a ticker counts only when Yahoo's name for it is the Atlas name. Read-only, about 15 minutes.
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { getCryptoMode, lastHour, panicSignal } from "../packages/core/crypto/modes.mjs";
import { PANIC_UNIVERSE } from "../packages/core/crypto/service.mjs";

// Chosen before any result was seen.
export const MIN_DAILY_VOLUME_USD = 20_000_000;
export const MIN_DAYS = 365;
const HOUR = 3_600_000, FIVE_MINUTES = 300_000;
const DOLLAR_COINS = new Set(["USDC", "USDT", "PYUSD", "USDE", "DAI", "TUSD", "USDP", "RLUSD", "USD1", "FDUSD", "USDS"]);
// Same coin under two names, checked by hand on 28 December 2026: Aerodrome became Aero and Toncoin became Gram.
const YAHOO_NAMES = { AERO: "Aerodrome Finance", CRV: "Curve DAO Token", GRAM: "Gram (prev. Toncoin)", XRP: "XRP" };
const { params } = getCryptoMode("crypto_panic");

const plain = name => String(name || "").toLowerCase().replace(/\s+usd$/, "").replace(/[^a-z0-9]/g, "");
const median = values => values.length ? [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] : 0;

/** Yahoo quotes for `code`, each marked with whether its name is the Atlas name. */
export function matchTickers(code, name, quotes) {
  const own = new RegExp(`^${code.replace(/[^A-Z0-9]/g, "")}\\d*-USD$`);
  const seen = new Map();
  for (const quote of quotes) {
    if (quote.quoteType !== "CRYPTOCURRENCY" || !own.test(quote.symbol)) continue;
    const title = quote.longname || quote.shortname || "";
    seen.set(quote.symbol, { ticker: quote.symbol, name: title.replace(/\s+USD$/, ""), same: plain(title) === plain(YAHOO_NAMES[code] || name) });
  }
  return [...seen.values()];
}

export function toBars(series) {
  const quote = series?.indicators?.quote?.[0] || {};
  return (series?.timestamp || []).flatMap((time, i) => {
    const [open, high, low, close] = ["open", "high", "low", "close"].map(key => quote[key]?.[i]);
    return [open, high, low, close].every(value => value > 0) ? [{ time: time * 1000, open, high, low, close, volume: quote.volume?.[i] || 0 }] : [];
  });
}

/**
 * One coin's trades. With 5-minute bars this is the bot's own signal. With hourly bars it is a stand-in: the first
 * rising 5-minute bar cannot be seen, so the coin is bought at the next hour's open. The stop wins inside a bar.
 */
export function replay(bars, market, step) {
  const hourly = step === HOUR, marketAt = new Map(market.map((bar, i) => [bar.time, i])), found = [];
  const change = (list, i) => {
    if (!hourly) return lastHour(list.slice(Math.max(0, i - 12), i + 1), list[i].time + step);
    return i > 0 && list[i].time - list[i - 1].time === HOUR ? { change: (list[i].close / list[i - 1].close - 1) * 100, rising: true } : null;
  };
  for (let i = 1; i < bars.length - 1; i += 1) {
    const at = marketAt.get(bars[i].time);
    if (at == null || bars[i + 1].time - bars[i].time !== step) continue;
    const coin = change(bars, i), btc = coin?.change <= -params.coinDrop ? change(market, at) : null;
    if (!panicSignal(coin, btc, params)) continue;
    const entry = bars[i + 1], stop = entry.open * (1 - params.stopPercent / 100);
    let j = i + 1, exit = null;
    for (; j < bars.length && !exit; j += 1) {
      if (bars[j].time - entry.time >= params.holdMs) exit = bars[j].open;
      else if (bars[j].low <= stop) exit = Math.min(bars[j].open, stop);
    }
    if (!exit) break; // Still open when the data ends.
    found.push({ at: new Date(entry.time).toISOString().slice(0, 16), coinPercent: +coin.change.toFixed(1), btcPercent: +btc.change.toFixed(1),
      gapPercent: +((entry.open / bars[i].close - 1) * 100).toFixed(1), grossPercent: +((exit / entry.open - 1) * 100).toFixed(2) });
    i = j - 1;
  }
  return found;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function yahoo(path) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await sleep(400);
    const response = await fetch(`https://query2.finance.yahoo.com${path}`, {
      headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20_000), redirect: "error" }).catch(() => null);
    if (response?.ok) return response.json();
    if (response?.status === 404 || response?.status === 422) return null;
    await sleep(response?.status === 429 ? 60_000 : 3000);
  }
  throw new Error(`Yahoo did not answer: ${path}`);
}
const search = async text => (await yahoo(`/v1/finance/search?q=${encodeURIComponent(text)}&quotesCount=20&newsCount=0`))?.quotes || [];
const chart = async (ticker, interval, range) => {
  const series = (await yahoo(`/v8/finance/chart/${encodeURIComponent(ticker)}?interval=${interval}&range=${range}`))?.chart?.result?.[0];
  return series?.meta?.symbol === ticker && series.meta.currency === "USD" ? toBars(series) : [];
};

async function main(output = "crypto-yahoo-check.json", only = []) {
  const { coins } = JSON.parse(await readFile(new URL("../packages/core/crypto/atlas-coins.json", import.meta.url), "utf8"));
  const result = { capturedAt: new Date().toISOString(), coins: {}, trades: [] };
  const save = () => writeFile(output, JSON.stringify(result, null, 1));
  const today = new Date().toISOString().slice(0, 10);
  for (const [code, { name }] of Object.entries(coins)) {
    if (DOLLAR_COINS.has(code) || (only.length && !only.includes(code))) continue;
    const row = result.coins[code] = { name };
    try {
      row.candidates = matchTickers(code, name, [...await search(name), ...await search(`${code}-USD`)]);
      for (const candidate of row.candidates) {
        const days = (await chart(candidate.ticker, "1d", "2y")).filter(bar => new Date(bar.time).toISOString().slice(0, 10) < today);
        candidate.days = days.length;
        candidate.lastDay = days.length ? new Date(days.at(-1).time).toISOString().slice(0, 10) : null;
        candidate.price = days.at(-1)?.close;
        candidate.volume = Math.round(median(days.slice(-30).map(bar => bar.volume)));
      }
    } catch (error) { row.error = error.message; }
    await save();
  }

  const market = { hour: await chart("BTC-USD", "1h", "730d"), five: await chart("BTC-USD", "5m", "60d") };
  for (const [code, row] of Object.entries(result.coins)) {
    const same = row.candidates?.filter(candidate => candidate.same) || [];
    if (same.length !== 1) continue;
    const [{ ticker, days, volume }] = same;
    if (!PANIC_UNIVERSE.includes(code) && (days < MIN_DAYS || volume < MIN_DAILY_VOLUME_USD)) continue;
    try {
      const hour = await chart(ticker, "1h", "730d"), five = await chart(ticker, "5m", "60d");
      row.tested = { ticker, hours: hour.length, from: hour.length ? new Date(hour[0].time).toISOString().slice(0, 10) : null,
        // Share of moments at which the bot could compute the last hour at all.
        readyPercent: five.length > 13 ? Math.round(five.slice(13).filter((bar, i) => lastHour(five.slice(i + 1, i + 14), bar.time + FIVE_MINUTES)).length
          / ((five.at(-1).time - five[13].time) / FIVE_MINUTES + 1) * 100) : 0 };
      result.trades.push(...replay(hour, market.hour, HOUR).map(trade => ({ code, bars: "1h", ...trade })),
        ...replay(five, market.five, FIVE_MINUTES).map(trade => ({ code, bars: "5m", ...trade })));
    } catch (error) { row.error = error.message; }
    await save();
  }

  // A crash with missing hours leaves no trade behind, so say where Bitcoin's own bars have a hole.
  const holes = market.hour.flatMap((bar, i, all) => i && bar.time - all[i - 1].time > HOUR ? [`${new Date(all[i - 1].time).toISOString().slice(0, 16)}+${(bar.time - all[i - 1].time) / HOUR}h`] : []);
  console.log(`BTC HOURLY HOLES: ${holes.join(" ") || "none"}`);
  const rows = Object.entries(result.coins);
  console.log("TESTED code|ticker|days|volumeM|hours|from|ready%");
  for (const [code, row] of rows.filter(([, row]) => row.tested)) {
    const { days, volume } = row.candidates.find(candidate => candidate.same);
    console.log([code, row.tested.ticker, days, Math.round(volume / 1e6), row.tested.hours, row.tested.from, row.tested.readyPercent].join("|"));
  }
  console.log("NAME DIFFERS, liquid: code|atlas name|ticker|yahoo name|days|volumeM|price");
  for (const [code, row] of rows.filter(([, row]) => !row.tested)) {
    for (const c of row.candidates || []) if (!c.same && c.volume >= MIN_DAILY_VOLUME_USD) console.log([code, row.name, c.ticker, c.name, c.days, Math.round(c.volume / 1e6), c.price].join("|"));
  }
  console.log("NO TICKER:", rows.filter(([, row]) => !row.error && !row.candidates.length).map(([code]) => code).join(" "));
  console.log("ERRORS:", rows.filter(([, row]) => row.error).map(([code, row]) => `${code} (${row.error})`).join(" ") || "none");
  console.log("LIQUID BUT SHORT HISTORY:", rows.flatMap(([code, row]) => (row.candidates || []).filter(c => c.same && !row.tested && c.volume >= MIN_DAILY_VOLUME_USD).map(c => `${code}:${c.days}d`)).join(" "));
  console.log("TRADES bars|code|entry|coin%|btc%|gap%|gross%");
  for (const t of result.trades) console.log([t.bars, t.code, t.at, t.coinPercent, t.btcPercent, t.gapPercent, t.grossPercent].join("|"));
  console.log(`Saved ${output}`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) await main(process.argv[2], process.argv.slice(3));
