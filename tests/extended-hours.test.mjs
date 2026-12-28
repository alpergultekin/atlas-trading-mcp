import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBotService } from "../packages/core/bot-service.mjs";
import { evaluateRisk } from "../packages/core/evaluate-risk.mjs";
import { parseIntradayBars, quoteFromIntraday, resolveScanUniverse, DEFAULT_SCAN_UNIVERSE } from "../packages/core/market-history.mjs";
import { dayMode } from "../packages/core/modes/day.mjs";
import { momentumMode } from "../packages/core/modes/momentum.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { marketPhase } from "../packages/core/research-schedule.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";
import { runRiskGate } from "../packages/core/risk-gate.mjs";

function store(directory) {
  return {
    reader: async (name, fallback) => {
      try { return JSON.parse(await fs.readFile(path.join(directory, name), "utf8")); } catch { return fallback; }
    },
    writer: async (name, value) => {
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, name), JSON.stringify(value, null, 2));
    }
  };
}

function yahooLoader(nowIso, prices, { stale = false } = {}) {
  const capturedAt = stale ? new Date(Date.parse(nowIso) - 20 * 60_000).toISOString() : nowIso;
  return async symbol => {
    const price = prices[symbol];
    if (!(price > 0)) return null;
    const start = Date.parse(capturedAt) - 20 * 60_000;
    const bars = Array.from({ length: 6 }, (_, index) => ({
      time: start + index * 5 * 60_000,
      date: "2026-12-21",
      minute: 500 + index * 5,
      open: price,
      high: price,
      low: price,
      close: price,
      volume: 1000
    }));
    return {
      bars,
      quote: { price, capturedAt, ageMs: stale ? 20 * 60_000 : 400, stale, currency: "USD" }
    };
  };
}

test("market phases cover pre-market, regular, after-hours, overnight, and weekend close", () => {
  assert.equal(marketPhase(new Date("2026-12-21T12:00:00.000Z")).phase, "pre_market");
  assert.equal(marketPhase(new Date("2026-12-21T15:00:00.000Z")).phase, "regular");
  assert.equal(marketPhase(new Date("2026-12-21T22:00:00.000Z")).phase, "after_hours");
  assert.equal(marketPhase(new Date("2026-12-22T03:00:00.000Z")).phase, "overnight");
  assert.equal(marketPhase(new Date("2026-12-19T15:00:00.000Z")).phase, "closed");
  assert.equal(marketPhase(new Date("2026-12-21T12:00:00.000Z")).phaseLabel, "Seans öncesi");
});

test("standalone scan universe prefers allowed symbols and never needs a portfolio snapshot", () => {
  assert.ok(DEFAULT_SCAN_UNIVERSE.includes("SPY"));
  assert.ok(DEFAULT_SCAN_UNIVERSE.includes("AAPL"));
  assert.deepEqual(resolveScanUniverse({ allowedSymbols: ["NVDA", "QQQ"] }), ["NVDA", "QQQ"]);
  assert.deepEqual(resolveScanUniverse({ allowedSymbols: [] }), [...DEFAULT_SCAN_UNIVERSE]);
});

test("Yahoo intraday parser keeps extended-hours five-minute bars and quote timestamps", () => {
  const series = {
    meta: { symbol: "SPY", currency: "USD", fulldayPrice: 501.2, regularMarketPrice: 500 },
    timestamp: [Date.parse("2026-12-21T09:00:00.000Z") / 1000, Date.parse("2026-12-21T09:05:00.000Z") / 1000],
    indicators: { quote: [{ open: [500, 500.5], high: [501, 501.4], low: [499.5, 500.2], close: [500.5, 501.2], volume: [10, 12] }] }
  };
  const bars = parseIntradayBars(series);
  assert.equal(bars.length, 2);
  assert.equal(bars[0].minute, 240);
  const quote = quoteFromIntraday(series, bars, Date.parse("2026-12-21T09:06:00.000Z"));
  assert.equal(quote.price, 501.2);
  assert.equal(quote.stale, false);
});

test("day and momentum modes stay regular-session only when extended hours are off", () => {
  const clock = { date: "2026-12-21", minute: 500, early: false, phase: "pre_market", tradable: true, weekday: "Mon" };
  const quotes = {
    connected: true,
    stale: false,
    snapshot: { quotes: [{ symbol: "AAPL", price: 100, currency: "USD", market: "US" }] }
  };
  const off = { ...DEFAULT_RISK_POLICY, extendedHoursEnabled: false };
  assert.match(dayMode.decide({ quotes, policy: off, clock, positions: [] })[0].reason, /normal seans dışında/);
  assert.match(momentumMode.decide({ quotes, policy: off, clock, positions: [] })[0].reason, /normal seans dışında/);
});

test("day mode can evaluate pre-market paper signals when extended hours are on", () => {
  const start = Date.parse("2026-12-21T09:00:00.000Z");
  const bars = {
    AAPL: Array.from({ length: 6 }, (_, index) => ({
      symbol: "AAPL",
      date: "2026-12-21",
      minute: 240 + index * 5,
      time: new Date(start + index * 5 * 60_000).toISOString(),
      open: 100 + index * 0.2,
      high: 100 + index * 0.2,
      low: 100 + index * 0.2,
      close: 100 + index * 0.2,
      price: 100 + index * 0.2,
      volume: 100
    }))
  };
  const decisions = dayMode.decide({
    bars,
    quotes: {
      connected: true,
      stale: false,
      snapshot: { capturedAt: bars.AAPL.at(-1).time, quotes: [{ symbol: "AAPL", price: 101, currency: "USD", market: "US" }] }
    },
    positions: [],
    policy: { ...DEFAULT_RISK_POLICY, extendedHoursEnabled: true },
    clock: { date: "2026-12-21", minute: 270, early: false, phase: "pre_market", tradable: true, weekday: "Mon", extendedHoursEnabled: true }
  });
  assert.equal(decisions[0].action, "buy");
  assert.match(decisions[0].reason, /uzatılmış saat|momentum/i);
});

test("Yahoo fallback scans when Atlas quotes are disconnected", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-yahoo-fallback-"));
  const files = store(directory);
  const now = "2026-12-21T15:00:00.000Z";
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse(now),
    loadQuotes: async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
    loadIntraday: yahooLoader(now, { SPY: 500, QQQ: 430, AAPL: 190, NVDA: 140 }),
    loadBars: async () => []
  });
  await bot.ready();
  await bot.setMode("swing");
  const started = await bot.start();
  assert.equal(started.dataSource, "yahoo-extended");
  assert.equal(started.dataSourceLabel, "Yahoo 24/5");
  assert.equal(started.sessionPhase, "regular");
  assert.ok(started.pipeline.screenedCount >= 1);
  assert.equal(started.liveLocked, true);
  await fs.rm(directory, { recursive: true, force: true });
});

test("fresh Atlas quotes stay primary even when Yahoo data is available", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-live-priority-"));
  const files = store(directory);
  const now = "2026-12-21T15:00:00.000Z";
  let yahooCalls = 0;
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse(now),
    loadQuotes: async () => ({
      connected: true,
      stale: false,
      ageMs: 400,
      snapshot: {
        capturedAt: now,
        quotes: [{ symbol: "NVDA", price: 140, currency: "USD", market: "US" }]
      }
    }),
    loadIntraday: async (...args) => {
      yahooCalls += 1;
      return yahooLoader(now, { SPY: 1, NVDA: 1 })(...args);
    },
    loadBars: async () => []
  });
  await bot.ready();
  const started = await bot.start();
  assert.equal(started.dataSource, "atlas-live");
  assert.equal(started.dataSourceLabel, "Atlas Canlı");
  assert.ok(started.pipeline.candidates.some(item => item.symbol === "NVDA"));
  assert.ok(yahooCalls < 20);
  await fs.rm(directory, { recursive: true, force: true });
});

test("stale Yahoo fallback still blocks new entries after a scan", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-yahoo-stale-"));
  const files = store(directory);
  const now = "2026-12-21T15:00:00.000Z";
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse(now),
    loadQuotes: async () => ({ connected: false, stale: true, ageMs: 45_000, snapshot: null }),
    loadIntraday: yahooLoader(now, { SPY: 500, AAPL: 190 }, { stale: true }),
    loadBars: async () => []
  });
  await bot.ready();
  await bot.setMode("swing");
  const started = await bot.start();
  assert.equal(started.dataSource, "yahoo-extended");
  assert.ok(started.pipeline.screenedCount >= 1);
  const ledger = await bot.getLedger();
  assert.equal(ledger.positions.length, 0);
  const decisions = await bot.decisions();
  assert.ok(decisions.decisions.some(entry => /eski|yok/.test(entry.reason) || entry.action === "hold"));
  await fs.rm(directory, { recursive: true, force: true });
});

test("risk engine accepts fresh Yahoo quotes and vetoes stale Yahoo quotes", () => {
  const now = Date.parse("2026-12-21T15:00:00.000Z");
  const ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  const fresh = evaluateRisk({
    decision: { action: "buy", symbol: "SPY", stop: 490, target: 520 },
    ledger,
    policy: DEFAULT_RISK_POLICY,
    quotes: {
      connected: true,
      stale: false,
      ageMs: 90_000,
      dataSource: "yahoo-extended",
      maxAgeMs: 12 * 60_000,
      snapshot: { capturedAt: new Date(now - 90_000).toISOString(), quotes: [{ symbol: "SPY", price: 500, currency: "USD" }] }
    },
    clock: { now, date: "2026-12-21", minute: 600 }
  });
  assert.equal(fresh.allowed, true);
  const stale = runRiskGate({
    decision: { action: "buy", symbol: "SPY", stop: 490, target: 520 },
    ledger,
    policy: DEFAULT_RISK_POLICY,
    quotes: {
      connected: true,
      stale: true,
      ageMs: 20 * 60_000,
      dataSource: "yahoo-extended",
      snapshot: { quotes: [{ symbol: "SPY", price: 500, currency: "USD" }] }
    },
    clock: { now }
  });
  assert.equal(stale.allowed, false);
  assert.match(stale.vetoReasons.join(" "), /eski|yok/);
});

test("open positions are priced from Yahoo before scan candidates and stop out while Atlas is closed", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-yahoo-stop-"));
  const files = store(directory);
  const now = "2026-12-21T15:00:00.000Z";
  await files.writer("paper-ledger.json", {
    ...createPaperLedger(DEFAULT_RISK_POLICY),
    positions: [{ symbol: "ZTS", quantity: 1, averageEntry: 100, stop: 97, target: 110, lastPrice: 100, openedAt: "2026-12-18T15:00:00.000Z", sessionDate: "2026-12-18" }]
  });
  const asked = [];
  const load = yahooLoader(now, { SPY: 500, QQQ: 430, AAPL: 190, ZTS: 95 });
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse(now),
    loadQuotes: async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
    loadIntraday: async symbol => { asked.push(symbol); return load(symbol); },
    loadBars: async () => []
  });
  await bot.ready();
  await bot.setMode("swing");
  await bot.start();
  assert.ok(asked.length > 1);
  assert.equal(asked[0], "ZTS");
  const ledger = await bot.getLedger();
  assert.equal(ledger.positions.length, 0);
  assert.equal(ledger.trades[0].side, "stop");
  assert.equal(ledger.trades[0].price, 95);
  await fs.rm(directory, { recursive: true, force: true });
});

test("an old quote inside a fresh snapshot blocks a buy but not a sell", () => {
  const now = Date.parse("2026-12-21T15:00:00.000Z");
  const quotesAt = ageMs => ({
    connected: true, stale: false, ageMs: 5_000, dataSource: "alpaca-iex", maxAgeMs: 120_000,
    snapshot: { quotes: [
      { symbol: "SPY", price: 500, currency: "USD", capturedAt: new Date(now - 5_000).toISOString(), origin: "alpaca" },
      { symbol: "ZTS", price: 100, currency: "USD", capturedAt: new Date(now - ageMs).toISOString(), origin: "yahoo" }
    ] }
  });
  const base = { policy: DEFAULT_RISK_POLICY, clock: { now, date: "2026-12-21", minute: 600 } };
  const buy = ageMs => evaluateRisk({ ...base, ledger: createPaperLedger(DEFAULT_RISK_POLICY), quotes: quotesAt(ageMs),
    decision: { action: "buy", symbol: "ZTS", stop: 97, target: 110 } });
  assert.equal(buy(5 * 60_000).allowed, true);
  assert.equal(buy(40 * 60_000).allowed, false);
  const held = { ...createPaperLedger(DEFAULT_RISK_POLICY), positions: [{ symbol: "ZTS", quantity: 1, averageEntry: 110, lastPrice: 100 }] };
  assert.equal(evaluateRisk({ ...base, ledger: held, quotes: quotesAt(40 * 60_000), decision: { action: "sell", symbol: "ZTS" } }).allowed, true);
});
