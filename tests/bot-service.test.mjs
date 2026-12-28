import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBotService } from "../packages/core/bot-service.mjs";
import { applyLedgerOrder, createPaperLedger, ledgerDrawdownPercent, ledgerEquity, PAPER_LEDGER_FILE } from "../packages/core/paper-ledger.mjs";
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

test("putPolicy capital increase with an open paper position preserves history and cash delta", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-capital-"));
  const files = store(directory);
  let ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  ledger = applyLedgerOrder({
    ledger, side: "buy", symbol: "NVDA", quantity: 0.4, price: 150,
    stop: 145, target: 160, reason: "seed buy", time: "2026-12-21T15:00:00.000Z"
  });
  await files.writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...DEFAULT_RISK_POLICY });
  await files.writer(PAPER_LEDGER_FILE, ledger);
  const bot = createBotService({
    directory,
    ...files,
    loadQuotes: async () => quotesAt("2026-12-21T15:00:00.000Z", { NVDA: 150 }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  const before = await bot.getLedger();
  const cashBefore = before.cash;
  const equityBefore = before.equity;
  const peakBefore = before.equityPeak;
  const dayStartBefore = before.dayStartEquity;
  const drawdownBefore = before.drawdownPercent;
  await bot.putPolicy({ ...DEFAULT_RISK_POLICY, capital: 10_000, maxOrderValue: 100 });
  const after = await bot.getLedger();
  const status = await bot.status();
  assert.equal(after.positions.length, 1);
  assert.equal(after.positions[0].symbol, "NVDA");
  assert.equal(after.trades.length, 1);
  assert.equal(after.capital, 10_000);
  assert.equal(after.cash, cashBefore + 9_900);
  assert.equal(after.equity, equityBefore + 9_900);
  assert.equal(after.equityPeak, peakBefore + 9_900);
  assert.equal(after.dayStartEquity, dayStartBefore + 9_900);
  assert.equal(after.drawdownPercent <= drawdownBefore + 0.01, true);
  assert.equal(status.policy.capital, 10_000);
  assert.equal(status.liveLocked, true);
  assert.equal(status.execution, "paper");
  await fs.rm(directory, { recursive: true, force: true });
});

test("startup reconciles policy.capital above a stale ledger.capital without dropping the open position", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-capital-boot-"));
  const files = store(directory);
  let ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  ledger = applyLedgerOrder({
    ledger, side: "buy", symbol: "AAPL", quantity: 0.5, price: 100,
    reason: "seed buy", time: "2026-12-21T15:00:00.000Z"
  });
  const legacy = { ...ledger };
  delete legacy.capital;
  await files.writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...DEFAULT_RISK_POLICY, capital: 10_000, maxOrderValue: 100 });
  await files.writer(PAPER_LEDGER_FILE, legacy);
  const bot = createBotService({
    directory,
    ...files,
    loadQuotes: async () => quotesAt("2026-12-21T15:00:00.000Z", { AAPL: 100 }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  const after = await bot.getLedger();
  assert.equal(after.positions[0].symbol, "AAPL");
  assert.equal(after.capital, 10_000);
  assert.equal(after.cash, ledger.cash + 9_900);
  assert.equal(after.equity, ledgerEquity(ledger) + 9_900);
  const disk = JSON.parse(await fs.readFile(path.join(directory, PAPER_LEDGER_FILE), "utf8"));
  assert.equal(disk.capital, 10_000);
  assert.equal(disk.positions[0].symbol, "AAPL");
  await fs.rm(directory, { recursive: true, force: true });
});

test("putPolicy capital decrease does not produce negative cash", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-capital-cut-"));
  const files = store(directory);
  let ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  ledger = applyLedgerOrder({
    ledger, side: "buy", symbol: "AAPL", quantity: 0.8, price: 100,
    reason: "seed buy", time: "2026-12-21T15:00:00.000Z"
  });
  await files.writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...DEFAULT_RISK_POLICY });
  await files.writer(PAPER_LEDGER_FILE, ledger);
  const bot = createBotService({
    directory,
    ...files,
    loadQuotes: async () => quotesAt("2026-12-21T15:00:00.000Z", { AAPL: 100 }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await assert.rejects(
    () => bot.putPolicy({ ...DEFAULT_RISK_POLICY, capital: 10, maxOrderValue: 10 }),
    /nakit yetersiz|Paper bakiyesini sıfırla/
  );
  const after = await bot.getLedger();
  const policy = await bot.getPolicy();
  assert.equal(after.cash >= 0, true);
  assert.equal(after.cash, 20);
  assert.equal(after.positions[0].symbol, "AAPL");
  assert.equal(policy.capital, 100);
  assert.equal(ledgerDrawdownPercent(after) >= 0, true);
  await fs.rm(directory, { recursive: true, force: true });
});

test("a browser_live fill needs both the portfolio and the notification", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-reconcile-"));
  const files = store(directory);
  let now = Date.parse("2026-12-21T14:40:00.000Z");
  let price = 100;
  let held = [];
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => now,
    loadQuotes: async () => quotesAt(new Date(now).toISOString(), { AAPL: price, NVDA: 150 }),
    loadPortfolio: async () => ({ connected: true, stale: false, snapshot: { capturedAt: new Date(now).toISOString(), positions: held } }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.putPolicy({ ...DEFAULT_RISK_POLICY, liveGuardrails: { maxLiveOrderValue: 1000, maxLiveOrdersPerDay: 5, maxSlippagePercent: 0.5, requireDomCalibration: false, feePerOrderUsd: 0 } });
  await bot.setMode("momentum");
  await bot.updateSleeve("sleeve-1", { executionMode: "browser_live" });
  await bot.start();
  for (const [at, next] of [["2026-12-21T14:43:00.000Z", 100.4], ["2026-12-21T14:46:00.000Z", 100.9]]) {
    now = Date.parse(at);
    price = next;
    await bot.cycle({ force: true });
  }
  const order = (await bot.claimBrowserOrder()).order;
  await bot.reportBrowserOrder(order.clientOrderId, { status: "submitted", limitPrice: 101 });
  now += 5_000;
  await bot.listBrowserOrders();
  assert.equal((await bot.getLedger()).positions.length, 0);
  held = [{ symbol: "AAPL", quantity: order.quantity, currency: "USD" }];
  now += 5_000;
  await bot.listBrowserOrders();
  assert.equal((await bot.getLedger()).positions.length, 0, "portfolio alone is not enough");
  const [queuedOrder] = (await bot.listBrowserOrders()).orders;
  const placed = new Date(queuedOrder.claimedAt);
  const month = placed.toLocaleDateString("tr-TR", { month: "long" });
  const time = placed.toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit" });
  const notice = `${placed.getDate()} ${month} ${time} tarihinde $101 fiyattan verdiğin AAPL limit alış emrin gerçekleşti.`;
  assert.deepEqual(await bot.confirmFromNotifications(order.clientOrderId, { texts: [notice] }), { confirmed: true });
  const ledger = await bot.getLedger();
  assert.equal(ledger.positions[0]?.symbol, "AAPL");
  assert.equal(ledger.trades.length, 1);
  // Sold by hand in Atlas: the stop fires, but there is nothing left to sell.
  held = [];
  now = Date.parse("2026-12-21T15:00:00.000Z");
  price = 80;
  await bot.cycle({ force: true });
  assert.equal((await bot.listBrowserOrders()).orders.filter(item => item.side === "sell").length, 0);
  // Control: with the shares visible again the same stop does send the sell.
  held = [{ symbol: "AAPL", quantity: order.quantity, currency: "USD" }];
  now += 10_000;
  await bot.cycle({ force: true });
  assert.equal((await bot.listBrowserOrders()).orders.filter(item => item.side === "sell").length, 1);
  await fs.rm(directory, { recursive: true, force: true });
});

test("a browser_live sleeve records a position only after the fill is confirmed", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-live-"));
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
  await bot.putPolicy({ ...DEFAULT_RISK_POLICY, liveGuardrails: { maxLiveOrderValue: 1000, maxLiveOrdersPerDay: 5, maxSlippagePercent: 0.5, requireDomCalibration: false, feePerOrderUsd: 0 } });
  await bot.setMode("momentum");
  await bot.updateSleeve("sleeve-1", { executionMode: "browser_live" });
  await bot.start();
  for (index = 1; index < samples.length; index += 1) await bot.cycle({ force: true });
  assert.equal((await bot.getLedger()).positions.length, 0);
  // An unclaimed order expires safely, so only the newest one may still be open.
  const before = (await bot.listBrowserOrders()).orders;
  const queued = before.filter(order => order.status === "pending");
  assert.equal(queued.length, 1);
  assert.equal(before.every(order => ["pending", "expired"].includes(order.status)), true);
  assert.equal(queued[0].symbol, "AAPL");

  index = samples.length - 1;
  await bot.claimBrowserOrder();
  await bot.reportBrowserOrder(queued[0].clientOrderId, { status: "submitted" });
  await bot.cycle({ force: true });
  assert.equal((await bot.getLedger()).positions.length, 0);
  assert.equal((await bot.listBrowserOrders()).orders.length, before.length);

  await bot.resolveBrowserOrder(queued[0].clientOrderId, { outcome: "filled" });
  const ledger = await bot.getLedger();
  assert.equal(ledger.positions[0]?.symbol, "AAPL");
  assert.equal(ledger.trades.length, 1);
  await assert.rejects(() => bot.resolveBrowserOrder(queued[0].clientOrderId, { outcome: "filled" }), /belirsiz/);
  await fs.rm(directory, { recursive: true, force: true });
});

test("a live buy is shrunk to the live limit and never picks a penny stock", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-penny-"));
  const files = store(directory);
  let now = Date.parse("2026-12-21T14:40:00.000Z");
  let price = 100;
  let penny = 1;
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => now,
    loadQuotes: async () => quotesAt(new Date(now).toISOString(), { AAPL: price, PENY: penny, NVDA: 150 }),
    loadPortfolio: async () => ({ connected: true, stale: false, snapshot: { capturedAt: new Date(now).toISOString(), positions: [] } }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.putPolicy({ ...DEFAULT_RISK_POLICY, capital: 10_000, maxOrderValue: 1000, liveGuardrails: { maxLiveOrderValue: 40, maxLiveOrdersPerDay: 5, maxSlippagePercent: 0.5, requireDomCalibration: false, feePerOrderUsd: 0 } });
  await bot.setMode("momentum");
  await bot.updateSleeve("sleeve-1", { capital: 10_000, maxOrderValue: 1000, executionMode: "browser_live" });
  await bot.start();
  for (const [at, next, cheap] of [["2026-12-21T14:43:00.000Z", 100.4, 1.2], ["2026-12-21T14:46:00.000Z", 100.9, 1.5]]) {
    now = Date.parse(at);
    price = next;
    penny = cheap;
    await bot.cycle({ force: true });
  }
  const { orders } = await bot.listBrowserOrders();
  assert.ok(orders.length >= 1);
  assert.ok(orders.every(order => order.symbol === "AAPL" && order.notionalUsd <= 40 && order.notionalUsd > 39));
  await fs.rm(directory, { recursive: true, force: true });
});

test("a paper sleeve skips shares under $5 but still sells one it holds", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-paper-penny-"));
  const files = store(directory);
  await files.writer("paper-ledger.json", {
    ...createPaperLedger(DEFAULT_RISK_POLICY),
    positions: [{ symbol: "OLDP", quantity: 1, averageEntry: 2, stop: 1.9, target: 3, lastPrice: 2, openedAt: "2026-12-18T15:00:00.000Z", sessionDate: "2026-12-18" }]
  });
  let now = Date.parse("2026-12-21T14:40:00.000Z");
  let prices = { AAPL: 100, PENY: 1, OLDP: 1.5 };
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => now,
    loadQuotes: async () => quotesAt(new Date(now).toISOString(), prices),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.setMode("momentum");
  await bot.start();
  for (const [at, next] of [["2026-12-21T14:43:00.000Z", { AAPL: 100.4, PENY: 1.2, OLDP: 1.5 }], ["2026-12-21T14:46:00.000Z", { AAPL: 100.9, PENY: 1.5, OLDP: 1.5 }]]) {
    now = Date.parse(at);
    prices = next;
    await bot.cycle({ force: true });
  }
  const { trades } = await bot.getLedger();console.log(JSON.stringify(trades),JSON.stringify((await bot.decisions()).decisions.map(d=>[d.symbol,d.action,d.reason])));
  assert.ok(trades.some(trade => trade.symbol === "OLDP" && trade.side === "stop"));
  const buys = trades.filter(trade => trade.side === "buy");
  assert.ok(buys.length >= 1);
  assert.ok(buys.every(trade => trade.symbol === "AAPL"));
  await fs.rm(directory, { recursive: true, force: true });
});
