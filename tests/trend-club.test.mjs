import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBotService } from "../packages/core/bot-service.mjs";
import { TREND_CLUB_UNIVERSE, trendClubPlan } from "../packages/core/modes/trend-club.mjs";
import { runTrendClub } from "../research/trend_club_test.mjs";

function days(end, count) {
  const list = [];
  for (let t = Date.parse(`${end}T14:30:00Z`); list.length < count; t -= 86_400_000) {
    if (![0, 6].includes(new Date(t).getUTCDay())) list.unshift(t);
  }
  return list;
}
const bar = (time, close, { low = close * 0.995, high = close * 1.005, volume = 1_000_000 } = {}) =>
  ({ time, open: close, high, low, close, adjusted: close, volume });

// Rises to 100, rests 20 days between 92 and 100, then `after` closes follow.
function stock(end, after = []) {
  const times = days(end, 260 + after.length);
  return times.map((time, i) => {
    if (i < 240) return bar(time, 60 + i * 0.16);
    if (i < 260) return bar(time, 97, { low: 92, high: 100 });
    const next = after[i - 260];
    return typeof next === "number" ? bar(time, next) : bar(time, next.close, next);
  });
}
const market = (end, last) => days(end, 300).map((time, i, all) => bar(time, i === all.length - 1 && last ? last : 500 + i * 0.1));
const flat = end => days(end, 300).map(time => bar(time, 50));
const BREAK = { close: 101, low: 99, volume: 2_000_000 };
const histories = (end, stocks, last) => ({
  QQQ: market(end, last), ...Object.fromEntries(TREND_CLUB_UNIVERSE.map(symbol => [symbol, flat(end)])), ...stocks
});
const picks = (stocks, last) => trendClubPlan(histories("2026-12-18", stocks, last), "2026-12-21").picks.map(pick => pick.symbol);

test("a high-volume close over the base is bought, one rule short of it is not", () => {
  const end = "2026-12-18";
  const plan = trendClubPlan(histories(end, { NVDA: stock(end, [BREAK]) }), "2026-12-21");
  assert.equal(plan.signalDate, end);
  assert.deepEqual(plan.picks.map(pick => pick.symbol), ["NVDA"]);
  assert.equal(plan.picks[0].stop, 99);
  assert.deepEqual(picks({ NVDA: stock(end, [{ ...BREAK, volume: 1_100_000 }]) }), [], "volume");
  assert.deepEqual(picks({ NVDA: stock(end, [{ ...BREAK, close: 106 }]) }), [], "too far over the level");
  assert.deepEqual(picks({ NVDA: stock(end, [{ ...BREAK, low: 96 }]) }), [], "reward too small");
  assert.deepEqual(picks({ NVDA: stock(end, [BREAK, 102]) }), [], "only the first close over the level");
  assert.deepEqual(picks({ NVDA: stock(end, [BREAK]) }, 400), [], "weak market");
});

test("today's unfinished bar is ignored and an old or short download never buys", () => {
  const end = "2026-12-18";
  const all = histories(end, { NVDA: stock(end, [BREAK]) });
  assert.deepEqual(trendClubPlan(all, end).picks, []);
  assert.equal(trendClubPlan(all, "2026-12-28").ready, false);
  for (const symbol of TREND_CLUB_UNIVERSE.slice(-20)) all[symbol] = [];
  assert.equal(trendClubPlan(all, "2026-12-21").ready, false);
});

test("the mode signals on the same days as the tested script", () => {
  // Pseudo-random walks with fixed seeds give both versions many different shapes.
  let seed = 7;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  const times = days("2026-12-18", 700);
  const walk = (start, drift, noise) => {
    let close = start;
    return times.map(time => {
      const open = close;
      close *= 1 + drift + (random() - 0.5) * noise;
      return { ...bar(time, close, { low: Math.min(open, close) * (1 - random() * 0.004), high: Math.max(open, close) * (1 + random() * 0.004), volume: 1e6 * (0.5 + random() * 1.5) }), open };
    });
  };
  const all = { QQQ: walk(400, 0.0004, 0.012) };
  for (const symbol of TREND_CLUB_UNIVERSE) all[symbol] = walk(100, 0.0006, 0.024);
  const day = bar => Math.floor(bar.time / 86_400_000);
  const data = Object.fromEntries(Object.entries(all).map(([symbol, bars]) => [symbol, bars.map(b => [day(b), b.open, b.high, b.low, b.close, b.volume])]));
  const trades = runTrendClub(data, { symbols: TREND_CLUB_UNIVERSE, exit: "trail" });
  assert.ok(trades.length > 20, `enough trades to compare: ${trades.length}`);
  const date = number => new Date(number * 86_400_000).toISOString().slice(0, 10);
  for (const trade of trades.slice(0, 25)) {
    const plan = trendClubPlan(all, date(trade.day));
    const pick = plan.picks.find(item => item.symbol === trade.symbol);
    assert.ok(pick, `${trade.symbol} ${date(trade.day)}`);
    const start = all[trade.symbol].findIndex(b => day(b) === trade.day);
    const end = all[trade.symbol].findIndex(b => day(b) === trade.end);
    const position = { symbol: trade.symbol, averageEntry: all[trade.symbol][start].open * 1.0005, stop: pick.stop, sessionDate: date(trade.day) };
    const exitOn = i => trendClubPlan(all, date(day(all[trade.symbol][i])), [position]).holdings[0].exit;
    assert.ok(exitOn(end), "sells on the tested day");
    if (end - 1 > start) assert.equal(exitOn(end - 1), null, "and not before");
  }
});

async function service() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-club-"));
  const files = new Map();
  const state = { now: "2026-12-21T15:00:00.000Z", end: "2026-12-18", after: [BREAK], qqq: null, price: 101 };
  const bot = createBotService({
    directory,
    reader: async (name, fallback) => (files.has(name) ? structuredClone(files.get(name)) : fallback),
    writer: async (name, value) => { files.set(name, structuredClone(value)); },
    nowFn: () => Date.parse(state.now),
    loadQuotes: async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
    loadBars: async symbol => symbol === "QQQ" ? market(state.end, state.qqq) : symbol === "NVDA" ? stock(state.end, state.after) : flat(state.end),
    loadIntraday: async () => ({
      bars: Array.from({ length: 6 }, (_, i) => ({
        time: Date.parse(state.now) - (5 - i) * 300_000, date: state.now.slice(0, 10), minute: 575 + i * 5,
        open: state.price, high: state.price, low: state.price, close: state.price, volume: 1000
      })),
      quote: { price: state.price, capturedAt: state.now, ageMs: 0, stale: false, currency: "USD" }
    })
  });
  await bot.ready();
  return { bot, state, done: () => fs.rm(directory, { recursive: true, force: true }) };
}

test("a paper sleeve buys a third, ignores an intraday dip and sells after a close under the stop", async () => {
  const { bot, state, done } = await service();
  await bot.putPolicy({ capital: 1000, maxOrderValue: 1000 });
  await bot.setMode("trend_club");
  await bot.start();
  let ledger = await bot.getLedger();
  assert.deepEqual(ledger.positions.map(item => [item.symbol, item.stop]), [["NVDA", 99]]);
  assert.ok(Math.abs(ledger.positions[0].quantity * 101 - 1000 / 3) < 1);

  state.price = 90;
  await bot.runCycle();
  assert.equal((await bot.getLedger()).positions.length, 1, "a dip during the day is not a sale");

  Object.assign(state, { now: "2026-12-22T15:00:00.000Z", end: "2026-12-21", after: [BREAK, 98], price: 98 });
  await bot.runCycle();
  ledger = await bot.getLedger();
  assert.equal(ledger.positions.length, 0);
  assert.equal(ledger.trades[0].side, "sell");
  await done();
});

test("a close of QQQ under its 50-day average sells the holding", async () => {
  const { bot, state, done } = await service();
  await bot.putPolicy({ capital: 1000, maxOrderValue: 1000 });
  await bot.setMode("trend_club");
  await bot.start();
  Object.assign(state, { now: "2026-12-22T15:00:00.000Z", end: "2026-12-21", after: [BREAK, 104], qqq: 400, price: 104 });
  await bot.runCycle();
  assert.equal((await bot.getLedger()).positions.length, 0);
  await done();
});

test("the mode is refused outside paper sleeves", async () => {
  const { bot, done } = await service();
  const id = (await bot.listSleeves()).activeSleeveId;
  await bot.updateSleeve(id, { executionMode: "browser_dry_run" });
  await assert.rejects(() => bot.setMode("trend_club"), /yalnızca Paper/);
  await bot.updateSleeve(id, { mode: "trend_club", executionMode: "paper" });
  await assert.rejects(() => bot.updateSleeve(id, { executionMode: "browser_live" }), /yalnızca Paper/);
  await done();
});
