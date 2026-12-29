import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBotService } from "../packages/core/bot-service.mjs";
import { evaluateRisk } from "../packages/core/evaluate-risk.mjs";
import { projectSessionVolume, volumeShareByMinute } from "../packages/core/intraday-volume.mjs";
import { rvol } from "../packages/core/modes/daily-metrics.mjs";
import { MONTHLY_STRENGTH_UNIVERSE, monthlyStrengthPlan } from "../packages/core/modes/monthly-strength.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";
import { createBroadScreener } from "../packages/core/broad-screener.mjs";

// Weekday bars up to `end`; growth is the daily change, so a higher growth means a stronger year.
function series(end, growth, count = 320) {
  const days = [];
  for (let t = Date.parse(`${end}T14:30:00Z`); days.length < count; t -= 86_400_000) {
    if (![0, 6].includes(new Date(t).getUTCDay())) days.unshift(t);
  }
  return days.map((time, i) => {
    const close = 100 * (1 + growth) ** (i - count + 1);
    return { time, open: close, high: close * 1.01, low: close * 0.99, close, adjusted: close, volume: 1_000_000 };
  });
}

const growthOf = leaders => symbol => {
  const rank = leaders.indexOf(symbol);
  return rank >= 0 ? 0.003 - rank * 0.0002 : -0.0005;
};
const histories = (end, leaders) => Object.fromEntries(MONTHLY_STRENGTH_UNIVERSE.map(symbol => [symbol, series(end, growthOf(leaders)(symbol))]));

test("the plan picks the three strongest rising funds from closes before the month", () => {
  const bars = histories("2026-12-18", ["GLD", "XLE", "TLT", "SPY"]);
  const plan = monthlyStrengthPlan(bars, "2026-12-21");
  assert.equal(plan.ready, true);
  assert.equal(plan.signalDate, "2026-11-30");
  assert.deepEqual(plan.picks.map(pick => pick.symbol), ["GLD", "XLE", "TLT"]);
  bars.QQQ = bars.QQQ.map(bar => (bar.time >= Date.parse("2026-12-01") ? { ...bar, close: 9999, adjusted: 9999, high: 9999 } : bar));
  assert.deepEqual(monthlyStrengthPlan(bars, "2026-12-21").picks.map(pick => pick.symbol), ["GLD", "XLE", "TLT"]);
});

test("falling funds are left out and incomplete or old history never trades", () => {
  const bars = histories("2026-12-18", ["GLD"]);
  assert.deepEqual(monthlyStrengthPlan(bars, "2026-12-21").picks.map(pick => pick.symbol), ["GLD"]);
  const partial = monthlyStrengthPlan({ ...bars, UUP: [] }, "2026-12-21");
  assert.equal(partial.ready, false);
  assert.deepEqual(partial.missing, ["UUP"]);
  assert.equal(monthlyStrengthPlan(bars, "2027-03-02").ready, false);
});

function store() {
  const files = new Map();
  return {
    files,
    reader: async (name, fallback) => (files.has(name) ? structuredClone(files.get(name)) : fallback),
    writer: async (name, value) => { files.set(name, structuredClone(value)); }
  };
}

async function service({ mode = "monthly_strength", saved } = {}) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-monthly-"));
  const { files, reader, writer } = saved || store();
  const market = { now: "2026-12-21T15:00:00.000Z", leaders: ["GLD", "XLE", "TLT"], end: "2026-12-18", price: 100 };
  const bot = createBotService({
    directory, reader, writer,
    nowFn: () => Date.parse(market.now),
    loadQuotes: async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
    loadBars: async symbol => (MONTHLY_STRENGTH_UNIVERSE.includes(symbol) ? series(market.end, growthOf(market.leaders)(symbol)) : []),
    loadIntraday: async () => {
      const bars = Array.from({ length: 6 }, (_, i) => ({
        time: Date.parse(market.now) - (5 - i) * 300_000, date: market.now.slice(0, 10), minute: 575 + i * 5,
        open: market.price, high: market.price, low: market.price, close: market.price, volume: 1000
      }));
      return { bars, quote: { price: market.price, capturedAt: market.now, ageMs: 0, stale: false, currency: "USD" } };
    }
  });
  await bot.ready();
  await bot.putPolicy({ capital: 7000, maxOrderValue: 7000 });
  if (mode) await bot.setMode(mode);
  return { bot, market, files, done: () => fs.rm(directory, { recursive: true, force: true }) };
}

test("a paper sleeve buys thirds, holds through a fall without a stop, and rotates next month", async () => {
  const { bot, market, done } = await service();
  await bot.start();
  let ledger = await bot.getLedger();
  assert.deepEqual(ledger.positions.map(item => item.symbol).sort(), ["GLD", "TLT", "XLE"]);
  for (const item of ledger.positions) {
    assert.ok(Math.abs(item.quantity * 100 - 7000 / 3) < 1);
    assert.equal(item.stop, null);
  }

  // 8% down: past the usual 3% stop. The rule holds until the list changes.
  market.price = 92;
  market.now = "2026-12-22T15:00:00.000Z";
  await bot.runCycle();
  ledger = await bot.getLedger();
  assert.equal(ledger.positions.length, 3);
  assert.equal(ledger.trades.length, 3);

  market.leaders = ["GLD", "XLE", "SMH"];
  market.end = "2027-01-04";
  market.price = 103;
  market.now = "2027-01-05T13:00:00.000Z";
  await bot.runCycle();
  assert.equal((await bot.getLedger()).trades.length, 3, "waits for the regular session");
  market.now = "2027-01-05T15:00:00.000Z";
  await bot.runCycle();
  ledger = await bot.getLedger();
  assert.deepEqual(ledger.positions.map(item => item.symbol).sort(), ["GLD", "SMH", "XLE"]);
  assert.deepEqual(ledger.trades.slice(0, 2).map(item => [item.side, item.symbol]), [["buy", "SMH"], ["sell", "TLT"]]);
  await done();
});

test("past the drawdown limit the monthly mode sells what left the list and buys nothing", async () => {
  const { bot, market, done } = await service();
  await bot.start();
  market.price = 85;
  market.leaders = ["GLD", "XLE", "SMH"];
  market.end = "2027-01-04";
  market.now = "2027-01-05T15:00:00.000Z";
  await bot.runCycle();
  const ledger = await bot.getLedger();
  assert.deepEqual(ledger.positions.map(item => item.symbol).sort(), ["GLD", "XLE"]);
  await done();
});

test("the monthly mode is refused outside paper sleeves", async () => {
  const { bot, done } = await service({ mode: "breakout" });
  const id = (await bot.listSleeves()).activeSleeveId;
  await bot.updateSleeve(id, { executionMode: "browser_dry_run" });
  await assert.rejects(() => bot.setMode("monthly_strength"), /yalnızca Paper/);
  await assert.rejects(() => bot.updateSleeve(id, { mode: "monthly_strength", name: "X" }), /yalnızca Paper/);
  await bot.updateSleeve(id, { mode: "monthly_strength", executionMode: "paper" });
  await assert.rejects(() => bot.updateSleeve(id, { executionMode: "browser_live" }), /yalnızca Paper/);
  assert.equal((await bot.listSleeves()).sleeves[0].executionMode, "paper");
  await done();
});

const clock = { date: "2026-12-21", minute: 750, phase: "regular", early: false };

test("today's volume is scaled to a full day only during the regular session", () => {
  const bars = { AAPL: series("2026-12-21", 0.001, 40) };
  bars.AAPL.at(-1).volume = 407_000;
  assert.ok(rvol(bars.AAPL) < 0.41);
  assert.ok(Math.abs(rvol(projectSessionVolume(bars, clock).AAPL) - 1) < 1e-9);
  assert.equal(bars.AAPL.at(-1).volume, 407_000, "the shared bars stay untouched");
  assert.equal(projectSessionVolume(bars, { ...clock, phase: "after_hours" }), bars);
  assert.equal(projectSessionVolume(bars, { ...clock, minute: 590 }), bars);
  const yesterday = { AAPL: bars.AAPL.slice(0, -1) };
  assert.equal(projectSessionVolume(yesterday, clock).AAPL, yesterday.AAPL);
  assert.equal(volumeShareByMinute(780), 0.443);
  assert.equal(volumeShareByMinute(780, { early: true }), 0.768);
});

test("paper and live scans of the same mode do not share a volume estimate", async () => {
  const screener = createBroadScreener({ loadBars: async () => {
    const bars = series("2026-12-21", 0.001, 80);
    bars.at(-1).volume = 407_000;
    return bars;
  } });
  const options = { mode: "breakout", allowedSymbols: ["AAPL"] };
  const paper = await screener.screen({ ...options, volumeClock: clock });
  const live = await screener.screen({ ...options, volumeClock: null });
  assert.equal(paper.candidates[0].metrics.rvol, 1);
  assert.equal(live.candidates[0].metrics.rvol, 0.41);
});

test("the loss brake reopens the next day for paper only", () => {
  const ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  ledger.trades = [1, 2, 3].map(n => ({ side: "stop", symbol: "AAPL", quantity: 1, price: 10, realizedPnl: -0.1, at: `2026-12-21T1${5 + n}:00:00Z` }));
  const brake = (date, daily) => evaluateRisk({
    decision: { action: "buy", symbol: "AAPL", price: 100, stop: 97 }, ledger,
    policy: { ...DEFAULT_RISK_POLICY, lossStreakResetsDaily: daily },
    quotes: { connected: true, stale: false, ageMs: 0, quotes: [{ symbol: "AAPL", price: 100, currency: "USD" }] },
    clock: { date }
  }).checks.find(check => check.name === "consecutiveLosses").passed;
  assert.equal(brake("2026-12-21", true), false);
  assert.equal(brake("2026-12-22", true), true);
  assert.equal(brake("2026-12-22", false), false);
});

test("the bot scales volume and reopens the loss brake for paper but not for browser sleeves", async () => {
  for (const [executionMode, expectedRvol, blocked] of [["paper", 1, false], ["browser_dry_run", 0.41, true]]) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-volume-"));
    const { reader, writer } = store();
    const now = "2026-12-21T17:30:00.000Z";
    const ledger = createPaperLedger({ ...DEFAULT_RISK_POLICY, capital: 7000, maxOrderValue: 7000 });
    ledger.trades = [1, 2, 3].map(() => ({ side: "stop", symbol: "MSFT", quantity: 1, price: 10, realizedPnl: -0.1, at: "2026-12-18T16:00:00Z" }));
    await writer("paper-sleeves.json", { activeSleeveId: "sleeve-1", sleeves: [{ id: "sleeve-1", name: "K", mode: "momentum", capital: 7000, maxOrderValue: 7000, executionMode, ledger }] });
    const bot = createBotService({
      directory, reader, writer, nowFn: () => Date.parse(now),
      loadQuotes: async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
      loadBars: async () => { const bars = series("2026-12-21", 0.001, 80); bars.at(-1).volume = 407_000; return bars; },
      loadIntraday: async () => {
        const bars = Array.from({ length: 8 }, (_, i) => {
          const price = 100 + i * 0.4;
          return { time: Date.parse(now) - (7 - i) * 60_000, date: "2026-12-21", minute: 743 + i, open: price, high: price, low: price, close: price, volume: 1000 };
        });
        return { bars, quote: { price: 102.8, capturedAt: now, ageMs: 0, stale: false, currency: "USD" } };
      }
    });
    await bot.ready();
    await bot.putPolicy({ convictionEnabled: false });
    const result = await bot.runCycle();
    assert.equal(result.pipeline.topSignal.metrics.rvol, expectedRvol, executionMode);
    assert.equal(result.pipeline.topSignal.side, "buy");
    const streak = result.pipeline.riskGate.checks.find(check => check.name === "consecutiveLosses");
    assert.equal(streak.passed, !blocked, executionMode);
    await fs.rm(directory, { recursive: true, force: true });
  }
});
