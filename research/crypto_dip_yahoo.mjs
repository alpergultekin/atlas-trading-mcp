// Replays the rejected dip rule (docs/crypto-research.tr.md, sixth research) on Yahoo's last 60 days of 5-minute prices:
// buy a coin 8% below its 24-hour mean on its first rising bar, sell after 24 hours or at a 10% loss.
//
//   node research/crypto_dip_yahoo.mjs
//
// Read-only, about 2 minutes. A signal uses completed bars and is filled at the next bar's open. The stop comes first.
import { pathToFileURL } from "node:url";
import { PANIC_UNIVERSE, yahooTicker } from "../packages/core/crypto/service.mjs";
import { toBars } from "./crypto_yahoo_check.mjs";

const STEP = 300_000, COOLDOWN = 30 * 60_000, COST = .003;
const params = { belowAverage: 8, holdMs: 24 * 3_600_000, stopPercent: 10, slots: 10 };
const DAY_BARS = 288;
const MIN_DAY_BARS = 230; // Yahoo leaves out some 5-minute bars.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Percent distance of the last completed bar from the mean close of the last 24 hours, or null when too few bars exist. */
function belowDayAverage(bars, now) {
  const done = bars.filter(bar => bar.time + STEP <= now);
  const last = done.at(-1);
  if (!last || now - last.time > 3 * STEP) return null;
  const day = done.filter(bar => bar.time > last.time - DAY_BARS * STEP);
  if (day.length < MIN_DAY_BARS) return null;
  const average = day.reduce((sum, bar) => sum + bar.close, 0) / day.length;
  return { change: (last.close / average - 1) * 100, rising: last.close > last.open };
}

/** One coin's trades and the share of bars at which the signal could be computed. */
export function replayDip(bars) {
  const found = [];
  let ready = 0, looked = 0, free = 0;
  for (let i = 288; i < bars.length - 1; i += 1) {
    looked += 1;
    const day = belowDayAverage(bars.slice(Math.max(0, i - 300), i + 1), bars[i].time + STEP);
    if (!day) continue;
    ready += 1;
    if (bars[i].time < free || day.change > -params.belowAverage || !day.rising || bars[i + 1].time - bars[i].time > 3 * STEP) continue;
    const entry = bars[i + 1], stop = entry.open * (1 - params.stopPercent / 100);
    let exit = null, at = null;
    for (let j = i + 1; j < bars.length && !exit; j += 1) {
      if (bars[j].time - entry.time >= params.holdMs) exit = bars[j].open;
      else if (bars[j].low <= stop) exit = Math.min(bars[j].open, stop);
      at = bars[j].time;
    }
    if (!exit) break; // Still open when the data ends.
    free = at + COOLDOWN;
    found.push({ time: entry.time, at: new Date(entry.time).toISOString().slice(0, 16), dip: +day.change.toFixed(1), net: (exit / entry.open) * (1 - COST) ** 2 - 1, until: at });
  }
  return { trades: found, readyPercent: looked ? Math.round(ready / looked * 100) : 0 };
}

async function fiveMinutes(ticker) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await sleep(500);
    const response = await fetch(`https://query2.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=60d`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20_000), redirect: "error" }).catch(() => null);
    if (response?.ok) {
      const series = (await response.json())?.chart?.result?.[0];
      return series?.meta?.symbol === ticker && series.meta.currency === "USD" ? toBars(series) : [];
    }
    await sleep(response?.status === 429 ? 60_000 : 3000);
  }
  return [];
}

async function main() {
  const all = [], empty = [], ready = [];
  for (const coin of PANIC_UNIVERSE) {
    const bars = await fiveMinutes(yahooTicker(coin));
    if (bars.length < 1000) { empty.push(coin); continue; }
    const result = replayDip(bars);
    ready.push(`${coin}:${result.readyPercent}`);
    all.push(...result.trades.map(trade => ({ coin, ...trade })));
  }
  all.sort((a, b) => a.time - b.time);
  console.log(`NO DATA: ${empty.join(" ") || "none"}`);
  console.log(`READY %: ${ready.join(" ")}`);
  console.log("coin|entry|dip%|net%");
  for (const trade of all) console.log([trade.coin, trade.at, trade.dip, (trade.net * 100).toFixed(2)].join("|"));
  const days = Map.groupBy(all, trade => trade.at.slice(0, 10));
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  for (const [day, trades] of days) console.log(`DAY ${day}: ${trades.length} trades, mean ${(mean(trades.map(t => t.net)) * 100).toFixed(2)}%`);
  let equity = 1, open = [];
  for (const trade of all) {
    open = open.filter(until => until > trade.time);
    if (open.length >= params.slots) continue;
    open.push(trade.until);
    equity *= 1 + trade.net / params.slots;
  }
  if (all.length) console.log(`TOTAL ${all.length} trades, ${days.size} days, mean ${(mean(all.map(t => t.net)) * 100).toFixed(2)}%, account ${((equity - 1) * 100).toFixed(2)}%`);
  else console.log("TOTAL no trades");
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) await main();
