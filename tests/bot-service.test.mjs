import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBotService } from "../packages/core/bot-service.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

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

test("bot loop writes decision-log entries and refuses entries when quotes are stale", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-"));
  const files = store(directory);
  let stale = true;
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse("2026-12-21T15:00:00.000Z"),
    loadQuotes: async () => quotesAt("2026-12-21T14:59:59.000Z", { AAPL: 100, NVDA: 150 }, stale),
    loadIntraday: async () => null
  });
  await bot.ready();
  await bot.putPolicy(DEFAULT_RISK_POLICY);
  await bot.setMode("momentum");
  const started = await bot.start();
  assert.equal(started.running, true);
  assert.equal(started.execution, "paper");
  assert.equal(started.pipeline.screenedCount, 0);
  assert.match(started.pipeline.scanReason, /bağlı değil|veri eski|Yahoo/);
  assert.equal(started.dataSource, "none");
  const decisions = await bot.decisions();
  assert.ok(decisions.decisions.length >= 1);
  assert.equal(decisions.decisions[0].action, "hold");
  assert.match(decisions.decisions[0].reason, /eski|yok/);
  const ledger = await bot.getLedger();
  assert.equal(ledger.positions.length, 0);
  assert.ok(ledger.blockedEntriesOnStaleData >= 1);
  await fs.rm(directory, { recursive: true, force: true });
});

test("kill switch blocks autonomous entries for every active mode", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-kill-"));
  const files = store(directory);
  const samples = [
    ["2026-12-21T14:30:00.000Z", 100],
    ["2026-12-21T14:33:00.000Z", 101],
    ["2026-12-21T14:36:00.000Z", 99.5],
    ["2026-12-21T14:39:00.000Z", 100.5],
    ["2026-12-21T14:42:00.000Z", 100.8],
    ["2026-12-21T14:46:00.000Z", 101.3],
    ["2026-12-21T14:48:00.000Z", 101.1],
    ["2026-12-21T14:50:00.000Z", 101.5]
  ];
  for (const mode of ["day", "breakout", "momentum"]) {
    let index = 0;
    const bot = createBotService({
      directory: path.join(directory, mode),
      reader: store(path.join(directory, mode)).reader,
      writer: store(path.join(directory, mode)).writer,
      nowFn: () => Date.parse(samples[Math.min(index, samples.length - 1)][0]),
      loadQuotes: async () => {
        const [at, price] = samples[Math.min(index, samples.length - 1)];
        return quotesAt(at, { AAPL: price, NVDA: 150 });
      },
      loadIntraday: async () => null,
      loadBars: async () => []
    });
    await bot.ready();
    await bot.setKillSwitch({ enabled: true });
    await bot.setMode(mode);
    const started = await bot.start();
    assert.equal(started.pipeline.screenedCount, 0);
    assert.match(started.pipeline.scanReason, /Kill Switch/);
    for (index = 0; index < samples.length; index += 1) await bot.cycle({ force: true });
    const ledger = await bot.getLedger();
    assert.equal(ledger.positions.length, 0, `${mode} opened a position under kill switch`);
    const decisions = await bot.decisions();
    assert.ok(decisions.decisions.some(entry => /Kill Switch/.test(entry.reason)));
  }
  await fs.rm(directory, { recursive: true, force: true });
});

test("momentum mode can open a paper position when risk checks pass", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-mom-"));
  const files = store(directory);
  const samples = [
    ["2026-12-21T14:40:00.000Z", { AAPL: 100, NVDA: 150 }],
    ["2026-12-21T14:43:00.000Z", { AAPL: 100.4, NVDA: 150.05 }],
    ["2026-12-21T14:46:00.000Z", { AAPL: 100.9, NVDA: 150.02 }]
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
  await bot.setMode("momentum");
  await bot.start();
  for (index = 1; index < samples.length; index += 1) await bot.cycle({ force: true });
  const ledger = await bot.getLedger();
  assert.equal(ledger.positions[0]?.symbol, "AAPL");
  const decisions = await bot.decisions();
  assert.ok(decisions.decisions.some(entry => entry.action === "buy" && entry.symbol === "AAPL" && entry.checks.length));
  const reloaded = createBotService({ directory, ...files, loadQuotes: async () => quotesAt(samples.at(-1)[0], samples.at(-1)[1]), loadIntraday: async () => null, loadBars: async () => [] });
  await reloaded.ready();
  assert.equal((await reloaded.getLedger()).positions[0].symbol, "AAPL");
  await fs.rm(directory, { recursive: true, force: true });
});
