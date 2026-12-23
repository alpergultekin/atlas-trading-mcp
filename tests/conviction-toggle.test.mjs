import test from "node:test";
import assert from "node:assert/strict";
import { runSignalPipeline } from "../packages/core/signal-pipeline.mjs";
import { runRiskGate } from "../packages/core/risk-gate.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";
import { swingMode } from "../packages/core/modes/swing.mjs";
import { breakoutMode } from "../packages/core/modes/breakout.mjs";
import { sectorMode } from "../packages/core/modes/sector.mjs";
import { createBotService } from "../packages/core/bot-service.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

function dailyBars(closes, { volume = 1_000_000, range = 0.3 } = {}) {
  return closes.map((close, index) => ({
    time: Date.parse("2026-09-01T00:00:00.000Z") + index * 86_400_000,
    open: close,
    high: close + range,
    low: Math.max(0.5, close - range),
    close,
    volume: typeof volume === "function" ? volume(index, closes.length) : volume
  }));
}

function quotes(prices) {
  return {
    connected: true,
    stale: false,
    ageMs: 400,
    snapshot: {
      capturedAt: "2026-12-21T15:00:00.000Z",
      quotes: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, currency: "USD", market: "US" }))
    }
  };
}

const clock = { now: Date.parse("2026-12-21T15:00:00.000Z"), date: "2026-12-21", minute: 600 };

function swingFixture() {
  const closes = [
    ...Array.from({ length: 60 }, (_, index) => 50 + index * 0.5),
    ...Array.from({ length: 20 }, (_, index) => 79.2 + (index % 4) * 0.05)
  ];
  const series = dailyBars(closes, { range: 0.15 });
  const spy = dailyBars(Array.from({ length: 80 }, (_, index) => 100 + index * 0.2));
  return {
    series,
    spy,
    quotes: quotes({ NVDA: series.at(-1).close, SPY: spy.at(-1).close }),
    dailyBars: { NVDA: series, SPY: spy, QQQ: spy }
  };
}

function breakoutFixture() {
  const closes = [
    ...Array.from({ length: 50 }, (_, index) => 80 + index * 0.4),
    ...Array.from({ length: 19 }, (_, index) => 100 + (index % 3) * 0.08),
    100.4
  ];
  const series = dailyBars(closes, {
    range: 0.12,
    volume: (index, total) => index === total - 1 ? 2_400_000 : 1_000_000
  });
  return {
    series,
    quotes: quotes({ AAPL: 100.4 }),
    dailyBars: { AAPL: series, SPY: series, QQQ: series }
  };
}

function sectorFixture() {
  const spy = dailyBars(Array.from({ length: 70 }, (_, index) => 100 + index * 0.15));
  const xlk = dailyBars(Array.from({ length: 70 }, (_, index) => 80 + index * 0.45));
  return {
    spy,
    xlk,
    quotes: quotes({ SPY: spy.at(-1).close, XLK: xlk.at(-1).close }),
    dailyBars: { SPY: spy, XLK: xlk, QQQ: spy }
  };
}

test("conviction on keeps the v0.6.0 filter, score override, and -14% stop cap", () => {
  const fixture = swingFixture();
  const raw = swingMode.decide({
    dailyBars: fixture.dailyBars,
    quotes: fixture.quotes,
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    candidates: [{ symbol: "NVDA", score: 74 }]
  })[0];
  const pipeline = runSignalPipeline({
    mode: "swing",
    quotes: fixture.quotes,
    dailyBars: fixture.dailyBars,
    positions: [],
    policy: DEFAULT_RISK_POLICY,
    clock,
    dataFresh: true
  });
  assert.equal(pipeline.conviction.enabled, true);
  assert.equal(pipeline.topSignal.side, "buy");
  assert.equal(pipeline.topSignal.symbol, "NVDA");
  assert.ok(pipeline.topSignal.score >= 65);
  assert.notEqual(pipeline.topSignal.score, raw.score);
  const cap = fixture.series.at(-1).close * (1 - 14 / 100);
  assert.ok(pipeline.topSignal.stopLoss >= cap - 1e-6);
  assert.match(pipeline.topSignal.rationale, /Swing/);
});

test("conviction off leaves swing, breakout, and sector buys ungated with original stops", () => {
  const swing = swingFixture();
  const rawSwing = swingMode.decide({
    dailyBars: swing.dailyBars,
    quotes: swing.quotes,
    positions: [],
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false, minConvictionScore: 99 },
    candidates: [{ symbol: "NVDA", score: 74 }]
  })[0];
  const swingPipeline = runSignalPipeline({
    mode: "swing",
    quotes: swing.quotes,
    dailyBars: swing.dailyBars,
    positions: [],
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false, minConvictionScore: 99 },
    clock,
    dataFresh: true
  });
  assert.equal(swingPipeline.conviction.enabled, false);
  assert.match(swingPipeline.conviction.verdict, /Conviction kapalı/);
  assert.equal(swingPipeline.topSignal.side, "buy");
  assert.equal(swingPipeline.topSignal.symbol, "NVDA");
  assert.equal(swingPipeline.topSignal.stopLoss, rawSwing.stop);
  assert.equal(swingPipeline.decisions[0].action, "buy");
  assert.equal(swingPipeline.decisions[0].stop, rawSwing.stop);

  const breakout = breakoutFixture();
  const rawBreakout = breakoutMode.decide({
    dailyBars: breakout.dailyBars,
    quotes: breakout.quotes,
    positions: [],
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false, minConvictionScore: 99 }
  })[0];
  const breakoutPipeline = runSignalPipeline({
    mode: "breakout",
    quotes: breakout.quotes,
    dailyBars: breakout.dailyBars,
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false, minConvictionScore: 99 },
    dataFresh: true
  });
  assert.equal(breakoutPipeline.topSignal.side, "buy");
  assert.equal(breakoutPipeline.topSignal.stopLoss, rawBreakout.stop);
  assert.match(breakoutPipeline.conviction.verdict, /bağımsız/);

  const sector = sectorFixture();
  const rawSector = sectorMode.decide({
    dailyBars: sector.dailyBars,
    quotes: sector.quotes,
    positions: [],
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false, minConvictionScore: 99 },
    regime: "risk_on"
  })[0];
  const sectorPipeline = runSignalPipeline({
    mode: "sector",
    quotes: sector.quotes,
    dailyBars: sector.dailyBars,
    policy: { ...DEFAULT_RISK_POLICY, convictionEnabled: false, minConvictionScore: 99 },
    dataFresh: true
  });
  assert.equal(sectorPipeline.topSignal.side, "buy");
  assert.equal(sectorPipeline.topSignal.symbol, "XLK");
  assert.equal(sectorPipeline.topSignal.stopLoss, rawSector.stop);
});

test("conviction on still downgrades a low-score equity buy", () => {
  const fixture = swingFixture();
  const pipeline = runSignalPipeline({
    mode: "swing",
    quotes: fixture.quotes,
    dailyBars: fixture.dailyBars,
    positions: [],
    policy: { ...DEFAULT_RISK_POLICY, minConvictionScore: 99 },
    clock,
    dataFresh: true
  });
  assert.equal(pipeline.conviction.enabled, true);
  assert.equal(pipeline.topSignal.side, "hold");
  assert.match(pipeline.topSignal.rationale, /Skor eşiği altında|Conviction/);
});

test("risk gate bypasses conviction score, slot cap, and skeptical veto when the layer is off", () => {
  const off = { ...DEFAULT_RISK_POLICY, convictionEnabled: false, maxOpenPositions: 2, maxConcurrentPositions: 1 };
  const quotesFeed = quotes({ SOXL: 40, NVDA: 80 });
  const low = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 50 },
    ledger: createPaperLedger(off),
    policy: off,
    quotes: quotesFeed,
    clock
  });
  assert.equal(low.allowed, true);
  assert.equal(low.decision, "allow");
  assert.equal(low.checks.some(check => check.name === "minConvictionScore"), false);
  assert.match(low.neden, /Conviction katmanı kapalı/);

  const fullLedger = createPaperLedger(off, {
    cash: 60,
    positions: [{ symbol: "NVDA", quantity: 1, averageEntry: 80, lastPrice: 80 }]
  });
  const extraSlot = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 40 },
    ledger: fullLedger,
    policy: off,
    quotes: quotesFeed,
    clock
  });
  assert.equal(extraSlot.allowed, true);
  assert.equal(extraSlot.checks.some(check => check.name === "maxConcurrentPositions"), false);

  const skeptical = runRiskGate({
    decision: {
      action: "buy",
      symbol: "SOXL",
      stop: 38.8,
      target: 42.4,
      score: 80,
      price: 40,
      metrics: { price: 40, sma20: 35, relativeStrength: 4, rvol: 1.4 }
    },
    ledger: createPaperLedger(off),
    policy: off,
    quotes: quotesFeed,
    clock
  });
  assert.equal(skeptical.allowed, true);
  assert.equal(skeptical.checks.some(check => check.name === "skepticalVeto"), false);

  const sell = runRiskGate({
    decision: { action: "sell", symbol: "NVDA" },
    ledger: fullLedger,
    policy: off,
    quotes: quotesFeed,
    clock
  });
  assert.equal(sell.allowed, true);
  assert.match(sell.neden, /İzin/);

  const hold = runRiskGate({
    decision: { action: "hold", reason: "Kurulum yok" },
    ledger: createPaperLedger(off),
    policy: off,
    quotes: quotesFeed,
    clock
  });
  assert.equal(hold.decision, "hold");
  assert.match(hold.neden, /Kurulum yok/);
});

test("base risk guards still veto when conviction is off", () => {
  const off = { ...DEFAULT_RISK_POLICY, convictionEnabled: false };
  const ledger = createPaperLedger(off);
  const quotesFeed = quotes({ SOXL: 40 });
  const killed = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 40 },
    ledger,
    policy: { ...off, killSwitch: true },
    quotes: quotesFeed,
    clock
  });
  assert.equal(killed.allowed, false);
  assert.match(killed.vetoReasons.join(" "), /Kill Switch/);
  assert.match(killed.neden, /Conviction katmanı kapalı/);

  const stale = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 40 },
    ledger,
    policy: off,
    quotes: { ...quotesFeed, stale: true, connected: false },
    clock
  });
  assert.equal(stale.decision, "veto");
  assert.match(stale.vetoReasons.join(" "), /eski|yok/);

  const blockedSymbol = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 40 },
    ledger,
    policy: { ...off, allowedSymbols: ["AAPL"] },
    quotes: quotesFeed,
    clock
  });
  assert.equal(blockedSymbol.allowed, false);
  assert.match(blockedSymbol.vetoReasons.join(" "), /izin listesinde değil/);
});

test("conviction on still vetoes low score, full slots, and skeptical setups", () => {
  const quotesFeed = quotes({ SOXL: 40, NVDA: 80 });
  const low = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 50 },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes: quotesFeed,
    clock
  });
  assert.equal(low.allowed, false);
  assert.match(low.vetoReasons.join(" "), /Skor eşiği altında \(50 < 65\)/);
  assert.equal(/Conviction katmanı kapalı/.test(low.neden), false);

  const capped = runRiskGate({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, score: 80 },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY, {
      cash: 60,
      positions: [{ symbol: "NVDA", quantity: 1, averageEntry: 80, lastPrice: 80 }]
    }),
    policy: { ...DEFAULT_RISK_POLICY, maxOpenPositions: 2, maxConcurrentPositions: 1 },
    quotes: quotesFeed,
    clock
  });
  assert.equal(capped.allowed, false);
  assert.match(capped.vetoReasons.join(" "), /Eşzamanlı pozisyon limiti dolu \(1\/1\)/);

  const skeptical = runRiskGate({
    decision: {
      action: "buy",
      symbol: "SOXL",
      stop: 38.8,
      target: 42.4,
      score: 80,
      price: 40,
      metrics: { price: 40, sma20: 35, relativeStrength: 4, rvol: 1.4 }
    },
    ledger: createPaperLedger(DEFAULT_RISK_POLICY),
    policy: DEFAULT_RISK_POLICY,
    quotes: quotesFeed,
    clock
  });
  assert.equal(skeptical.allowed, false);
  assert.match(skeptical.neden, /Şüpheci veto/);
});

test("bot service deactivates conviction gates when the layer is off and keeps kill switch", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-conviction-off-"));
  const files = {
    reader: async (name, fallback) => {
      try { return JSON.parse(await fs.readFile(path.join(directory, name), "utf8")); } catch { return fallback; }
    },
    writer: async (name, value) => {
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, name), JSON.stringify(value, null, 2));
    }
  };
  const fixture = swingFixture();
  await files.writer("daily-history.json", { NVDA: fixture.series, SPY: fixture.spy, QQQ: fixture.spy });
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => clock.now,
    loadQuotes: async () => fixture.quotes,
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.putPolicy({
    ...DEFAULT_RISK_POLICY,
    convictionEnabled: false,
    minConvictionScore: 99,
    maxConcurrentPositions: 1,
    maxOpenPositions: 2
  });
  await bot.setMode("swing");
  const started = await bot.start();
  assert.equal(started.policy.convictionEnabled, false);
  assert.equal(started.conviction.enabled, false);
  assert.match(started.conviction.verdict, /Conviction kapalı/);
  assert.equal(started.pipeline.conviction.enabled, false);
  const decisions = await bot.decisions();
  assert.equal(decisions.decisions.some(entry => /Skor eşiği altında|Eşzamanlı pozisyon limiti|Şüpheci veto/.test(entry.reason)), false);

  await bot.setKillSwitch({ enabled: true });
  const killed = await bot.cycle({ force: true });
  assert.match(killed.pipeline.scanReason, /Kill Switch/);
  assert.equal(killed.conviction.enabled, false);
  await fs.rm(directory, { recursive: true, force: true });
});
