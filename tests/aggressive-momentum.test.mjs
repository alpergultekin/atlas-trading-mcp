import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { aggressiveMomentumMaxSlots, aggressiveMomentumMode } from "../packages/core/modes/aggressive-momentum.mjs";
import { momentumMode } from "../packages/core/modes/momentum.mjs";
import { listStrategyModes, resolveActiveMode } from "../packages/core/modes/index.mjs";
import { createBotService } from "../packages/core/bot-service.mjs";
import { applyLedgerOrder, createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";
import { screenBroadUniverse } from "../packages/core/broad-screener.mjs";
import { US_EQUITY_UNIVERSE, US_ETF_UNIVERSE } from "../packages/core/us-universe.mjs";
import { runPaperBacktest } from "../packages/core/paper-backtest.mjs";
import { runRiskGate } from "../packages/core/risk-gate.mjs";

function bar(offsetMin, price, symbol = "AAPL") {
  const start = Date.parse("2026-12-21T14:30:00.000Z");
  return {
    symbol,
    date: "2026-12-21",
    minute: 570 + offsetMin,
    time: new Date(start + offsetMin * 60_000).toISOString(),
    open: price,
    high: price,
    low: price,
    close: price,
    price,
    volume: 100
  };
}

function quotes(prices, capturedAt = "2026-12-21T14:50:00.000Z") {
  return {
    connected: true,
    stale: false,
    snapshot: {
      capturedAt,
      quotes: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, currency: "USD", market: "US" }))
    }
  };
}

const clock = { date: "2026-12-21", minute: 590, early: false, phase: "regular", tradable: true };
const multiPolicy = {
  ...DEFAULT_RISK_POLICY,
  convictionEnabled: false,
  maxOpenPositions: 5,
  maxConcurrentPositions: 5,
  maxTradesPerDay: 20,
  capital: 10_000,
  maxOrderValue: 2_000,
  stopLossPercent: 3
};

function risingBars(symbol, startPrice, step) {
  return [bar(10, startPrice, symbol), bar(13, startPrice + step, symbol), bar(16, startPrice + step * 2, symbol)];
}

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

function quotesAt(at, prices, stale = false) {
  return {
    connected: !stale,
    stale,
    ageMs: stale ? 45_000 : 400,
    snapshot: {
      capturedAt: at,
      quotes: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, currency: "USD", market: "US" }))
    }
  };
}

test("aggressive momentum is an active selectable high-risk mode", () => {
  const modes = listStrategyModes();
  const mode = modes.find(item => item.id === "aggressive_momentum");
  assert.equal(mode.label, "Agresif Trend & Momentum");
  assert.equal(mode.timeframe, "5m");
  assert.equal(mode.active, true);
  assert.equal(mode.comingSoon, false);
  assert.equal(mode.selectable, true);
  assert.equal(mode.riskLevel, "high");
  assert.equal(resolveActiveMode("aggressive_momentum").id, "aggressive_momentum");
});

test("aggressive momentum max slots honor conviction, maxOpenPositions, and the 5-slot cap", () => {
  assert.equal(aggressiveMomentumMaxSlots({ convictionEnabled: true, maxConcurrentPositions: 3, maxOpenPositions: 8 }), 3);
  assert.equal(aggressiveMomentumMaxSlots({ convictionEnabled: false, maxOpenPositions: 9 }), 5);
  assert.equal(aggressiveMomentumMaxSlots({ convictionEnabled: false, maxOpenPositions: 2 }), 2);
  assert.equal(aggressiveMomentumMaxSlots({ convictionEnabled: true, maxConcurrentPositions: 4, maxOpenPositions: 2 }), 2);
});

test("aggressive momentum can enter a second symbol while a position is already open", () => {
  const bars = {
    AAPL: risingBars("AAPL", 100, 0.2),
    NVDA: risingBars("NVDA", 150, 0.4)
  };
  const decisions = aggressiveMomentumMode.decide({
    bars,
    quotes: quotes({ AAPL: 100.4, NVDA: 150.8 }),
    positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 100.4, stop: 98.9, target: 103.4 }],
    policy: multiPolicy,
    clock
  });
  assert.equal(decisions.some(item => item.action === "buy" && item.symbol === "NVDA"), true);
  assert.equal(decisions.some(item => item.action === "buy" && item.symbol === "AAPL"), false);
  assert.match(decisions.find(item => item.action === "buy").reason, /Agresif momentum|kısa trend/i);
});

test("aggressive momentum does not open a duplicate position in the same symbol", () => {
  const bars = {
    AAPL: risingBars("AAPL", 100, 0.25),
    NVDA: [bar(10, 150, "NVDA"), bar(13, 150.02, "NVDA"), bar(16, 150.01, "NVDA")]
  };
  const decisions = aggressiveMomentumMode.decide({
    bars,
    quotes: quotes({ AAPL: 100.5, NVDA: 150.01 }),
    positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 100.2, stop: 98.7, target: 103.2 }],
    policy: { ...multiPolicy, maxOpenPositions: 5 },
    clock
  });
  assert.equal(decisions.some(item => item.action === "buy" && item.symbol === "AAPL"), false);
});

test("aggressive momentum exits quickly when short-term momentum turns negative", () => {
  const bars = {
    AAPL: [bar(10, 100), bar(13, 99.9), bar(16, 99.8)]
  };
  const decisions = aggressiveMomentumMode.decide({
    bars,
    quotes: quotes({ AAPL: 99.8 }),
    positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 100.2, stop: 98.7, target: 103.2 }],
    policy: multiPolicy,
    clock
  });
  assert.equal(decisions[0].action, "sell");
  assert.equal(decisions[0].symbol, "AAPL");
  assert.match(decisions[0].reason, /Agresif momentum zayıfladı \(-0\.\d+%\) · hızlı paper çıkış|kısa trendin altına indi/);
});

test("aggressive momentum can emit a sell and a new buy in the same cycle", () => {
  const bars = {
    AAPL: [bar(10, 100), bar(13, 99.85), bar(16, 99.7)],
    NVDA: risingBars("NVDA", 150, 0.45)
  };
  const decisions = aggressiveMomentumMode.decide({
    bars,
    quotes: quotes({ AAPL: 99.7, NVDA: 150.9 }),
    positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 100.1, stop: 98.6, target: 103.1 }],
    policy: multiPolicy,
    clock
  });
  assert.equal(decisions.some(item => item.action === "sell" && item.symbol === "AAPL"), true);
  assert.equal(decisions.some(item => item.action === "buy" && item.symbol === "NVDA"), true);
});

test("aggressive momentum respects maxOpenPositions when ranking new entries", () => {
  const bars = {
    AAPL: risingBars("AAPL", 100, 0.3),
    NVDA: risingBars("NVDA", 150, 0.5),
    AMD: risingBars("AMD", 120, 0.4)
  };
  const decisions = aggressiveMomentumMode.decide({
    bars,
    quotes: quotes({ AAPL: 100.6, NVDA: 151, AMD: 120.8 }),
    positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 100.3 }],
    policy: { ...multiPolicy, maxOpenPositions: 1, convictionEnabled: false },
    clock
  });
  assert.equal(decisions.filter(item => item.action === "buy").length, 0);
});

test("aggressive momentum uses tighter stops and faster targets than the raw policy stop", () => {
  const bars = { NVDA: risingBars("NVDA", 150, 0.5) };
  const decisions = aggressiveMomentumMode.decide({
    bars,
    quotes: quotes({ NVDA: 151 }),
    positions: [],
    policy: { ...multiPolicy, stopLossPercent: 3 },
    clock
  });
  const buy = decisions.find(item => item.action === "buy");
  assert.equal(buy.symbol, "NVDA");
  assert.ok(Math.abs(buy.stop - 151 * (1 - 1.5 / 100)) < 1e-9);
  assert.ok(Math.abs(buy.target - 151 * (1 + 3 / 100)) < 1e-9);
});

test("standard momentum still locks new entries while a position is open", () => {
  const bars = {
    AAPL: risingBars("AAPL", 100, 0.4),
    NVDA: risingBars("NVDA", 150, 0.5)
  };
  const decisions = momentumMode.decide({
    bars,
    quotes: quotes({ AAPL: 100.8, NVDA: 151 }),
    positions: [{ symbol: "AAPL", quantity: 1, averageEntry: 100.4 }],
    policy: DEFAULT_RISK_POLICY,
    clock
  });
  assert.equal(decisions[0].action, "hold");
  assert.match(decisions[0].reason, /pozisyon açık/);
});

test("aggressive momentum stays regular-session only when extended hours are off and trades in 24/5 when on", () => {
  const quotesOff = quotes({ AAPL: 100.4 });
  const off = { ...multiPolicy, extendedHoursEnabled: false };
  const pre = { date: "2026-12-21", minute: 500, early: false, phase: "pre_market", tradable: true, weekday: "Mon" };
  assert.match(aggressiveMomentumMode.decide({ quotes: quotesOff, policy: off, clock: pre, positions: [] })[0].reason, /normal seans dışında/);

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
  const decisions = aggressiveMomentumMode.decide({
    bars,
    quotes: {
      connected: true,
      stale: false,
      snapshot: { capturedAt: bars.AAPL.at(-1).time, quotes: [{ symbol: "AAPL", price: 101, currency: "USD", market: "US" }] }
    },
    positions: [],
    policy: { ...multiPolicy, extendedHoursEnabled: true },
    clock: { date: "2026-12-21", minute: 270, early: false, phase: "pre_market", tradable: true, weekday: "Mon", extendedHoursEnabled: true }
  });
  assert.equal(decisions[0].action, "buy");
  assert.match(decisions[0].reason, /Agresif momentum/);
});

test("aggressive momentum entries still pass the sleeve risk gate, maxOpenPositions, and kill switch", () => {
  const ledger = createPaperLedger(multiPolicy);
  const buy = {
    action: "buy",
    symbol: "NVDA",
    stop: 148,
    target: 154,
    price: 150,
    reason: "Agresif momentum 0.20% · kısa trend eğimi 0.20% · hızlı paper giriş"
  };
  const quotesNow = quotes({ NVDA: 150 }, "2026-12-21T15:00:00.000Z");
  const clockNow = { ...clock, now: Date.parse("2026-12-21T15:00:00.000Z") };
  const allowed = runRiskGate({ decision: buy, ledger, policy: multiPolicy, quotes: quotesNow, clock: clockNow, regime: "neutral" });
  assert.equal(allowed.allowed, true);

  const full = applyLedgerOrder({
    ledger, side: "buy", symbol: "AAPL", quantity: 1, price: 100, stop: 98.5, target: 103, reason: "seed", time: "2026-12-21T15:00:00.000Z"
  });
  const blockedSlots = runRiskGate({
    decision: buy,
    ledger: full,
    policy: { ...multiPolicy, maxOpenPositions: 1 },
    quotes: quotesNow,
    clock: clockNow,
    regime: "neutral"
  });
  assert.equal(blockedSlots.allowed, false);
  assert.equal(blockedSlots.checks.find(check => check.name === "maxOpenPositions").passed, false);

  const killed = runRiskGate({
    decision: buy,
    ledger,
    policy: { ...multiPolicy, killSwitch: true },
    quotes: quotesNow,
    clock: clockNow,
    regime: "neutral"
  });
  assert.equal(killed.allowed, false);
  assert.match(killed.vetoReasons.join(" "), /Kill Switch/);
});

test("bot service processes aggressive momentum multi-position cycles through the risk gate", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-agg-mom-"));
  const files = store(directory);
  const samples = [
    ["2026-12-21T14:40:00.000Z", { AAPL: 100, NVDA: 150, AMD: 120 }],
    ["2026-12-21T14:43:00.000Z", { AAPL: 100.2, NVDA: 150.4, AMD: 120.3 }],
    ["2026-12-21T14:46:00.000Z", { AAPL: 100.45, NVDA: 150.9, AMD: 120.7 }],
    ["2026-12-21T14:49:00.000Z", { AAPL: 100.7, NVDA: 151.4, AMD: 121.1 }]
  ];
  let index = 0;
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse(samples[Math.min(index, samples.length - 1)][0]),
    loadQuotes: async () => {
      const [at, prices] = samples[Math.min(index, samples.length - 1)];
      return quotesAt(at, prices);
    },
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.putPolicy(multiPolicy);
  await bot.setMode("aggressive_momentum");
  await bot.start();
  for (index = 1; index < samples.length; index += 1) await bot.cycle({ force: true });
  const ledger = await bot.getLedger();
  assert.ok(ledger.positions.length >= 2);
  assert.equal(new Set(ledger.positions.map(item => item.symbol)).size, ledger.positions.length);
  const decisions = await bot.decisions();
  assert.ok(decisions.decisions.some(entry => entry.action === "buy" && entry.checks.length));
  await fs.rm(directory, { recursive: true, force: true });
});

test("kill switch blocks aggressive momentum paper entries", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-agg-kill-"));
  const files = store(directory);
  const samples = [
    ["2026-12-21T14:40:00.000Z", { NVDA: 150 }],
    ["2026-12-21T14:43:00.000Z", { NVDA: 150.5 }],
    ["2026-12-21T14:46:00.000Z", { NVDA: 151.1 }]
  ];
  let index = 0;
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse(samples[Math.min(index, samples.length - 1)][0]),
    loadQuotes: async () => {
      const [at, prices] = samples[Math.min(index, samples.length - 1)];
      return quotesAt(at, prices);
    },
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.putPolicy(multiPolicy);
  await bot.setKillSwitch({ enabled: true });
  await bot.setMode("aggressive_momentum");
  await bot.start();
  for (index = 1; index < samples.length; index += 1) await bot.cycle({ force: true });
  assert.equal((await bot.getLedger()).positions.length, 0);
  await fs.rm(directory, { recursive: true, force: true });
});

test("aggressive momentum sleeve can be created beside momentum and trend following", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-agg-sleeve-"));
  const files = store(directory);
  const bot = createBotService({
    directory,
    ...files,
    loadQuotes: async () => quotesAt("2026-12-21T15:00:00.000Z", { AAPL: 100 }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.setMode("momentum");
  await bot.createSleeve({ name: "Agresif kova", mode: "aggressive_momentum", capital: 4000, maxOrderValue: 4000 });
  await bot.createSleeve({ name: "Trend kovası", mode: "trend_following", capital: 3000, maxOrderValue: 3000 });
  const status = await bot.status();
  const aggressive = status.sleeves.find(item => item.mode === "aggressive_momentum");
  assert.equal(status.sleeves.length, 3);
  assert.equal(aggressive.modeLabel, "Agresif Trend & Momentum");
  assert.equal(aggressive.capital, 4000);
  assert.equal(status.liveLocked, true);
  await fs.rm(directory, { recursive: true, force: true });
});

function barsFromCloses(closes, { volume = 1_000_000, range = 0.4 } = {}) {
  return closes.map((close, index) => ({
    time: Date.parse("2026-09-01T00:00:00.000Z") + index * 86_400_000,
    open: close,
    high: close + range,
    low: Math.max(0.5, close - range),
    close,
    volume: typeof volume === "function" ? volume(index, closes.length) : volume
  }));
}

test("aggressive momentum broad screener prefers liquid short-term movers", () => {
  const symbols = [...US_EQUITY_UNIVERSE, ...US_ETF_UNIVERSE];
  const histories = {
    SPY: barsFromCloses(Array.from({ length: 80 }, (_, index) => 100 + index * 0.12), { range: 0.3, volume: 40_000_000 }),
    QQQ: barsFromCloses(Array.from({ length: 80 }, (_, index) => 90 + index * 0.14), { range: 0.3, volume: 30_000_000 })
  };
  for (const symbol of symbols) {
    if (["NVDA", "TSLA", "PLTR", "COIN", "AMD"].includes(symbol)) {
      histories[symbol] = barsFromCloses([
        ...Array.from({ length: 70 }, (_, index) => 20 + index * 0.12),
        29.4, 30.2, 31.3, 32.6, 34.1, 35.8, 37.6, 39.5, 41.6, 43.9
      ], { range: 0.4, volume: (index, total) => index > total - 5 ? 8_000_000 : 2_000_000 });
    } else if (US_ETF_UNIVERSE.includes(symbol)) {
      histories[symbol] = barsFromCloses(Array.from({ length: 80 }, (_, index) => 40 + index * 0.2), { range: 0.25, volume: 12_000_000 });
    } else {
      histories[symbol] = barsFromCloses(Array.from({ length: 80 }, (_, index) => 80 - index * 0.15), { range: 0.7, volume: 500_000 });
    }
  }
  const aggressive = screenBroadUniverse({ mode: "aggressive_momentum", histories });
  const swing = screenBroadUniverse({ mode: "swing", histories });
  const trend = screenBroadUniverse({ mode: "trend_following", histories });
  assert.ok(aggressive.shortlistCount >= 12 && aggressive.shortlistCount <= 15);
  assert.notDeepEqual(aggressive.shortlist, swing.shortlist);
  assert.notDeepEqual(aggressive.shortlist, trend.shortlist);
  assert.ok(aggressive.candidates.some(item => ["NVDA", "TSLA", "PLTR", "COIN", "AMD"].includes(item.symbol)));
  assert.match(aggressive.candidates[0].reasons.join(" "), /ivme|göreli güç|hacim|likit|hareket|RVOL|trend/i);
});

test("paper backtest runs the shared engine for aggressive_momentum", async () => {
  const closes = Array.from({ length: 90 }, (_, index) => 40 + index * 0.22);
  const nvda = barsFromCloses(closes, { range: 0.35, volume: 3_000_000 });
  const spy = barsFromCloses(Array.from({ length: nvda.length }, (_, index) => 100 + index * 0.1));
  const report = await runPaperBacktest({
    mode: "aggressive_momentum",
    symbol: "NVDA",
    dailyBars: { NVDA: nvda, SPY: spy, QQQ: spy },
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false, maxOpenPositions: 3 }
  });
  assert.equal(report.available, true);
  assert.equal(report.mode, "aggressive_momentum");
  assert.equal(report.sameEngine, true);
  assert.equal(report.liveLocked, true);
  assert.match(report.summary, /aggressive_momentum|Eğitim|Canlı defter/);
});
