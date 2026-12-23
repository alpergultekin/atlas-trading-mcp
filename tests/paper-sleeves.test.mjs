import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBotService } from "../packages/core/bot-service.mjs";
import { applyLedgerOrder, createPaperLedger, PAPER_LEDGER_FILE } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";
import { MAX_SLEEVES } from "../packages/core/paper-sleeves.mjs";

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

function quotesAt(at, prices) {
  return {
    connected: true,
    stale: false,
    ageMs: 400,
    snapshot: {
      capturedAt: at,
      quotes: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, currency: "USD", market: "US" }))
    }
  };
}

test("startup migrates the existing paper ledger and open AMD position into sleeve 1", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-sleeve-migrate-"));
  const files = store(directory);
  let ledger = createPaperLedger({ ...DEFAULT_RISK_POLICY, capital: 3000, maxOrderValue: 3000 });
  ledger = applyLedgerOrder({
    ledger, side: "buy", symbol: "AMD", quantity: 2, price: 120,
    stop: 110, target: 140, reason: "seed AMD", time: "2026-12-21T15:00:00.000Z"
  });
  await files.writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...DEFAULT_RISK_POLICY, capital: 3000, maxOrderValue: 3000 });
  await files.writer(PAPER_LEDGER_FILE, ledger);
  await files.writer("bot-state.json", { running: false, mode: "day", lastReason: "Bot durdu" });
  const bot = createBotService({
    directory,
    ...files,
    loadQuotes: async () => quotesAt("2026-12-21T15:00:00.000Z", { AMD: 121 }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  const status = await bot.status();
  assert.equal(status.activeSleeveId, "sleeve-1");
  assert.equal(status.sleeves.length, 1);
  assert.equal(status.sleeves[0].id, "sleeve-1");
  assert.equal(status.ledger.positions[0].symbol, "AMD");
  assert.equal(status.sleeves[0].positions[0].symbol, "AMD");
  assert.equal(status.ledger.cash, ledger.cash);
  assert.equal(status.combined.totalPositions, 1);
  assert.equal(status.liveLocked, true);
  const disk = JSON.parse(await fs.readFile(path.join(directory, "paper-sleeves.json"), "utf8"));
  assert.equal(disk.sleeves[0].ledger.positions[0].symbol, "AMD");
  await fs.rm(directory, { recursive: true, force: true });
});

test("parallel sleeves keep independent budgets, ledgers, and start/stop state", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-sleeve-parallel-"));
  const files = store(directory);
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse("2026-12-21T15:00:00.000Z"),
    loadQuotes: async () => quotesAt("2026-12-21T14:59:59.000Z", { AAPL: 100, NVDA: 150 }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.putPolicy({ ...DEFAULT_RISK_POLICY, capital: 3000, maxOrderValue: 3000 });
  await bot.setMode("day");
  await bot.createSleeve({ name: "Trend kovası", mode: "trend_following", capital: 7000, maxOrderValue: 7000 });
  let status = await bot.status();
  assert.equal(status.sleeves.length, 2);
  assert.equal(status.combined.totalCapital, 10_000);
  const sleeve2 = status.sleeves.find(item => item.id === "sleeve-2");
  assert.equal(sleeve2.mode, "trend_following");
  assert.equal(sleeve2.capital, 7000);
  assert.equal(status.ledger.capital, 3000);

  await bot.startSleeveById("sleeve-1");
  await bot.startSleeveById("sleeve-2");
  status = await bot.status();
  assert.equal(status.sleeves.every(item => item.running), true);
  assert.equal(status.combined.runningCount, 2);

  await bot.selectSleeve("sleeve-2");
  status = await bot.status();
  assert.equal(status.activeSleeveId, "sleeve-2");
  assert.equal(status.mode, "trend_following");
  assert.equal(status.policy.capital, 7000);
  assert.equal(status.ledger.capital, 7000);

  await bot.updateSleeve("sleeve-2", { capital: 8000 });
  status = await bot.status();
  assert.equal(status.ledger.capital, 8000);
  assert.equal(status.ledger.cash, 8000);

  await bot.stopSleeveById("sleeve-1");
  status = await bot.status();
  assert.equal(status.sleeves.find(item => item.id === "sleeve-1").running, false);
  assert.equal(status.sleeves.find(item => item.id === "sleeve-2").running, true);

  await bot.resetSleevePaperById("sleeve-2");
  status = await bot.status();
  assert.equal(status.ledger.positions.length, 0);
  assert.equal(status.ledger.cash, 8000);

  await assert.rejects(() => bot.deleteSleeve("sleeve-2"), /çalışan|durdur/i);
  await bot.stopSleeveById("sleeve-2");
  await bot.deleteSleeve("sleeve-2");
  status = await bot.status();
  assert.equal(status.sleeves.length, 1);
  await assert.rejects(() => bot.deleteSleeve("sleeve-1"), /Son kova/);
  await fs.rm(directory, { recursive: true, force: true });
});

test("sleeve cap is four and kill switch stops every sleeve", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-sleeve-cap-"));
  const files = store(directory);
  const bot = createBotService({
    directory,
    ...files,
    loadQuotes: async () => quotesAt("2026-12-21T15:00:00.000Z", { AAPL: 100 }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.createSleeve({ name: "Kova 2", mode: "momentum", capital: 1000 });
  await bot.createSleeve({ name: "Kova 3", mode: "swing", capital: 1000 });
  await bot.createSleeve({ name: "Kova 4", mode: "breakout", capital: 1000 });
  assert.equal((await bot.status()).sleeves.length, MAX_SLEEVES);
  await assert.rejects(() => bot.createSleeve({ name: "Kova 5", mode: "day", capital: 1000 }), /En fazla 4/);
  await bot.startSleeveById("sleeve-1");
  await bot.startSleeveById("sleeve-2");
  await bot.setKillSwitch({ enabled: true });
  const status = await bot.status();
  assert.equal(status.killSwitch, true);
  assert.equal(status.sleeves.every(item => item.running === false), true);
  assert.equal(status.combined.runningCount, 0);
  await fs.rm(directory, { recursive: true, force: true });
});
