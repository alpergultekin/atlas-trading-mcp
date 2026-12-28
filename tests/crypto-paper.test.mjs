import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { belowDayAverage, cryptoTargets, getCryptoMode, lastHour } from "../packages/core/crypto/modes.mjs";
import { runCryptoBacktest } from "../packages/core/crypto/backtest.mjs";
import { loadExtendedHoursBars } from "../packages/core/market-history.mjs";
import { completedCloses, createCryptoPaperService, CRYPTO_STATE_FILE, CRYPTO_UNIVERSE, PANIC_UNIVERSE, yahooTicker } from "../packages/core/crypto/service.mjs";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-26T00:05:00Z");
const rising = Array.from({ length: 200 }, (_, i) => 100 * 1.01 ** i);
const falling = rising.toReversed();
const flat = rising.map(() => 0.1);

// The last bar is today's unfinished one, priced far away so that using it would show.
function bars(closes, now) {
  const today = Math.floor(now / DAY) * DAY;
  return [...closes.map((close, i) => ({ time: today - (closes.length - i) * DAY, close })), { time: today, close: 1e-9 }];
}

function setup({ files = {}, series = {} } = {}) {
  // The daily rules are tested with breakout unless a test saves another mode.
  const world = { now: NOW, series, quotes: {}, files: { [CRYPTO_STATE_FILE]: { mode: "crypto_breakout" }, ...files }, writes: 0 };
  const service = createCryptoPaperService({
    nowFn: () => world.now,
    reader: async (name, fallback) => structuredClone(world.files[name] ?? fallback),
    writer: async (name, value) => { world.files[name] = structuredClone(value); world.writes += 1; },
    loadDaily: async symbol => bars(world.series[symbol] || flat, world.now),
    loadQuote: async symbol => symbol in world.quotes ? world.quotes[symbol]
      : { price: (world.series[symbol] || flat).at(-1), capturedAt: new Date(world.now - 60_000).toISOString() },
    loadFiveMinute: async symbol => { world.asked = [...(world.asked || []), symbol]; return world.minutes?.[symbol] || null; },
    sendDryRun: async order => { world.sent = [...(world.sent || []), order]; if (world.noQueue) throw new Error("Kill Switch açık"); },
    loadDryRuns: async () => world.sent || []
  });
  return { world, service };
}

test("breakout and momentum stay in cash while Bitcoin falls, and a held coin keeps its place", () => {
  for (const id of ["crypto_breakout", "crypto_momentum"]) {
    assert.deepEqual(cryptoTargets(getCryptoMode(id), { BTC: falling, ETH: rising }), []);
    assert.deepEqual(cryptoTargets(getCryptoMode(id), { BTC: rising, ETH: falling }).map(t => t.symbol), ["BTC"]);
  }
  const strong = rising.map((v, i) => v * 1.01 ** i);
  const history = { BTC: rising, A: strong, B: strong, C: strong };
  assert.ok(cryptoTargets(getCryptoMode("crypto_breakout"), history, ["BTC"]).some(t => t.symbol === "BTC"));
  assert.equal(cryptoTargets(getCryptoMode("crypto_breakout"), history).length, 3);
});

test("backtest fills on the next close, charges costs and ignores later prices", () => {
  const start = Date.parse("2025-01-01");
  const make = closes => ({ BTC: closes.map((close, i) => ({ date: new Date(start + i * DAY).toISOString().slice(0, 10), close })) });
  const mode = getCryptoMode("crypto_breakout");
  const run = (closes, extra) => runCryptoBacktest({ series: make(closes), mode, from: "2025-01-01", to: "2025-07-19", ...extra });
  const free = run(rising, { costPercent: 0 });
  // First allowed choice is day 150, so the buy is day 151 and one third is invested to day 199.
  assert.ok(Math.abs(free.returnPercent - (rising[199] / rising[151] - 1) / 3 * 100) < 1e-6);
  assert.ok(run(rising).returnPercent < free.returnPercent);
  const cut = { from: "2025-01-01", to: "2025-06-20" };
  const changed = rising.map((v, i) => i > 175 ? v / 10 : v);
  assert.deepEqual(run(rising, cut), run(changed, cut));
});

test("only completed days count", () => {
  assert.equal(completedCloses(bars(rising, NOW), NOW).length, 200);
  assert.equal(completedCloses(null, NOW).length, 0);
});

test("paper service buys once per day, survives a restart and sells when the rule ends", async () => {
  const { world, service } = setup({ series: { BTC: rising, DOGE: rising.map(v => v / 5000) } });
  const bought = await service.start();
  assert.deepEqual(bought.ledger.positions.map(p => p.symbol).sort(), ["BTC", "DOGE"]);
  assert.ok(bought.ledger.cash > 330 && bought.ledger.cash < 340);
  assert.ok(bought.ledger.equity < 1000 && bought.ledger.equity > 995);
  const doge = bought.ledger.trades.find(t => t.symbol === "DOGE");
  assert.ok(Math.abs(doge.price / (rising[199] / 5000 * 1.0015) - 1) < 1e-9);
  assert.equal((await service.cycle()).ledger.trades.length, 2);

  const again = setup({ files: world.files, series: world.series });
  assert.equal((await again.service.status()).running, true);
  again.world.now += DAY;
  again.world.series = { BTC: [...rising, 100], DOGE: world.series.DOGE.concat(0.001) };
  const sold = await again.service.cycle();
  assert.deepEqual(sold.ledger.positions, []);
  assert.equal(sold.ledger.trades.filter(t => t.side === "sell").length, 2);
  assert.ok(sold.ledger.equity < bought.ledger.equity);
});

test("missing or stale data never trades and is retried", async () => {
  const { world, service } = setup({ series: { BTC: rising } });
  world.quotes.BTC = { price: 700, capturedAt: new Date(NOW - 3_600_000).toISOString() };
  const waiting = await service.start();
  assert.equal(waiting.ledger.trades.length, 0);
  assert.equal(waiting.decidedFor, null);
  delete world.quotes.BTC;
  assert.equal((await service.cycle()).ledger.trades.length, 1);
  world.now += 2 * DAY;
  world.series = { BTC: [] };
  const held = await service.cycle();
  assert.equal(held.ledger.positions.length, 1);
  assert.match(held.lastReason, /bekleniyor/);
});

test("kill switch and drawdown stop buys but not sells", async () => {
  const { world, service } = setup({ series: { BTC: rising }, files: { "risk-policy.json": { killSwitch: true } } });
  assert.equal((await service.start()).ledger.trades.length, 0);
  world.files["risk-policy.json"] = { killSwitch: false };
  world.now += DAY;
  assert.equal((await service.cycle()).ledger.trades.length, 1);
  world.files["risk-policy.json"] = { killSwitch: true };
  world.now += DAY;
  world.series = { BTC: falling };
  assert.equal((await service.cycle()).ledger.positions.length, 0);

  const saved = structuredClone(world.files[CRYPTO_STATE_FILE]);
  Object.assign(saved.ledger, { cash: 600, equityPeak: 1000 });
  const down = setup({ series: { BTC: rising }, files: { [CRYPTO_STATE_FILE]: { ...saved, decidedFor: null } } });
  const result = await down.service.cycle();
  assert.equal(result.ledger.positions.length, 0);
  assert.match(result.lastReason, /Zirveden düşüş/);
});

test("live stays locked and settings are validated", async () => {
  const { service, world } = setup({ series: { BTC: rising } });
  for (const stage of ["browser_live", "live"]) await assert.rejects(service.configure({ stage }), /yalnızca Paper ve Dry-Run/);
  await assert.rejects(service.configure({ mode: "day" }), /Bilinmeyen/);
  await assert.rejects(service.configure({ mode: "crypto_trend", capital: 1 }), /Sermaye/);
  assert.equal((await service.status()).mode, "crypto_breakout");
  assert.equal(world.writes, 0);
  assert.equal((await service.configure({ mode: "crypto_trend", capital: 500 })).ledger.cash, 500);
  await service.start();
  await assert.rejects(service.configure({ capital: 900 }), /sıfırla/);
  const cleared = await service.reset();
  assert.deepEqual([cleared.running, cleared.ledger.cash, cleared.ledger.trades.length], [false, 500, 0]);
  await assert.rejects(service.cycle(), /başlat/);
  assert.equal(new Set(CRYPTO_UNIVERSE).size, CRYPTO_UNIVERSE.length);
});

test("the bot scans only coins found in Atlas", async () => {
  const { coins } = JSON.parse(await readFile(new URL("../packages/core/crypto/atlas-coins.json", import.meta.url), "utf8"));
  assert.deepEqual([...CRYPTO_UNIVERSE, ...PANIC_UNIVERSE].filter(symbol => !(symbol in coins)), []);
});

test("every panic coin is asked from Yahoo under its own ticker", async t => {
  assert.equal(new Set(PANIC_UNIVERSE).size, PANIC_UNIVERSE.length);
  assert.equal(yahooTicker("BTC"), "BTC-USD");
  assert.equal(yahooTicker("SUI"), "SUI20947-USD");
  const asked = [];
  t.mock.method(globalThis, "fetch", async url => {
    asked.push(decodeURIComponent(new URL(url).pathname.split("/").at(-1)));
    return { ok: false };
  });
  for (const symbol of PANIC_UNIVERSE) await loadExtendedHoursBars(yahooTicker(symbol));
  assert.deepEqual(asked, PANIC_UNIVERSE.map(yahooTicker));
});

// Thirteen completed bars that move by `change` percent over the last hour, then one unfinished bar.
function hourOf(change, now, { rising = true } = {}) {
  const end = Math.floor(now / 300_000) * 300_000;
  const done = Array.from({ length: 13 }, (_, i) => {
    const close = 100 * (1 + change / 100 * i / 12);
    return { time: end - (13 - i) * 300_000, open: rising ? close * .99 : close * 1.01, close };
  });
  return [...done, { time: end, open: 1, close: 1 }];
}

test("the last hour uses completed, recent and unbroken bars", () => {
  assert.ok(Math.abs(lastHour(hourOf(-12, NOW), NOW).change + 12) < 1e-9);
  assert.equal(lastHour(hourOf(-12, NOW), NOW + 3_600_000), null);
  assert.equal(lastHour(hourOf(-12, NOW).filter((_, i) => i !== 6), NOW), null);
  assert.equal(lastHour(null, NOW), null);
});

test("panic mode buys only when Bitcoin and the coin crash together, and sells after 24 hours", async () => {
  const { world, service } = setup();
  await service.configure({ mode: "crypto_panic" });
  world.minutes = { BTC: hourOf(-1, NOW), ETH: hourOf(-15, NOW) };
  assert.equal((await service.start()).ledger.trades.length, 0);
  assert.deepEqual(world.asked, ["BTC"]);

  world.minutes = { BTC: hourOf(-4, NOW), ETH: hourOf(-15, NOW), SOL: hourOf(-20, NOW, { rising: false }), XRP: hourOf(-6, NOW) };
  const bought = await service.cycle();
  assert.deepEqual(bought.ledger.positions.map(p => p.symbol), ["ETH"]);
  assert.ok(bought.ledger.cash > 899 && bought.ledger.cash < 901);
  assert.equal((await service.cycle()).ledger.trades.length, 1);

  world.now += DAY;
  world.minutes = { BTC: hourOf(-4, world.now), ETH: hourOf(-15, world.now) };
  const sold = await service.cycle();
  assert.deepEqual(sold.ledger.trades.map(t => t.side), ["sell", "buy"]);
  assert.match(sold.ledger.trades[0].reason, /24 saat/);
});

test("panic mode stops out, keeps an unpriced coin and obeys the kill switch", async () => {
  const { world, service } = setup({ files: { "risk-policy.json": { killSwitch: true } } });
  await service.configure({ mode: "crypto_panic" });
  world.minutes = { BTC: hourOf(-4, NOW), ETH: hourOf(-15, NOW) };
  assert.equal((await service.start()).ledger.trades.length, 0);
  world.files["risk-policy.json"] = { killSwitch: false };
  assert.equal((await service.cycle()).ledger.positions.length, 1);
  world.minutes = {};
  world.quotes.ETH = null;
  world.now += 2 * DAY;
  assert.equal((await service.cycle()).ledger.positions.length, 1);
  world.now -= 2 * DAY - 600_000;
  world.quotes.ETH = { price: 0.069, capturedAt: new Date(world.now).toISOString() };
  const stopped = await service.cycle();
  assert.equal(stopped.ledger.positions.length, 0);
  assert.match(stopped.ledger.trades[0].reason, /stop/);
});

// A flat day whose last completed bar sits `change` percent lower and is rising, then one unfinished bar.
function dayOf(change, now, { rising = true } = {}) {
  const end = Math.floor(now / 300_000) * 300_000;
  const done = Array.from({ length: 288 }, (_, i) => ({ time: end - (288 - i) * 300_000, open: 100, close: 100 }));
  const close = 100 * (1 + change / 100);
  done[287] = { ...done[287], open: close * (rising ? .99 : 1.01), close };
  return [...done, { time: end, open: 1, close: 1 }];
}

test("the distance from the day's average uses completed, recent bars and needs most of the day", () => {
  assert.ok(Math.abs(belowDayAverage(dayOf(-10, NOW), NOW).change + 9.97) < .01);
  assert.equal(belowDayAverage(dayOf(-10, NOW), NOW + 3_600_000), null);
  assert.ok(belowDayAverage(dayOf(-10, NOW).filter((_, i) => i % 6), NOW));
  assert.equal(belowDayAverage(dayOf(-10, NOW).slice(100), NOW), null);
  assert.equal(belowDayAverage(null, NOW), null);
});

test("dip mode buys the deepest rising dips without a Bitcoin crash, looks once per bar, and sells on stop or after 24 hours", async () => {
  const { world, service } = setup();
  await service.configure({ mode: "crypto_dip" });
  world.minutes = { BTC: dayOf(0, NOW), ETH: dayOf(-10, NOW), SOL: dayOf(-20, NOW, { rising: false }), XRP: dayOf(-6, NOW), ADA: dayOf(-15, NOW) };
  const bought = await service.start();
  assert.deepEqual(bought.ledger.trades.map(t => t.symbol).toReversed(), ["ADA", "ETH"]);
  assert.match(bought.ledger.trades[0].reason, /24 saat ortalamasından %-10/);
  const asked = world.asked.length;
  assert.equal(asked, PANIC_UNIVERSE.length);
  world.now += 60_000;
  await service.cycle();
  assert.equal(world.asked.length, asked);

  world.minutes = {};
  world.quotes.ETH = { price: 0.089, capturedAt: new Date(world.now).toISOString() };
  const stopped = await service.cycle();
  assert.deepEqual(stopped.ledger.positions.map(p => p.symbol), ["ADA"]);
  assert.match(stopped.ledger.trades[0].reason, /%10 stop/);
  world.now += DAY;
  const sold = await service.cycle();
  assert.equal(sold.ledger.positions.length, 0);
  assert.match(sold.ledger.trades[0].reason, /24 saat doldu/);
});

test("Dry-Run copies each paper trade to Atlas and paper keeps working without it", async () => {
  const paper = setup({ series: { BTC: rising, ETH: rising } });
  await paper.service.start();
  assert.equal(paper.world.sent, undefined);

  for (const noQueue of [false, true]) {
    const { service, world } = setup({ series: { BTC: rising, ETH: rising } });
    world.noQueue = noQueue;
    await service.configure({ stage: "browser_dry_run" });
    const status = await service.start();
    assert.equal(status.stage, "browser_dry_run");
    assert.equal(world.files[CRYPTO_STATE_FILE].stage, "browser_dry_run");
    assert.deepEqual(world.sent.map(order => order.symbol).sort(), status.ledger.positions.map(item => item.symbol).sort());
    assert.ok(world.sent.length > 0 && world.sent.every(order => order.side === "buy" && order.expectedPrice === rising.at(-1) && order.notionalUsd > 0));
  }
});

test("a single Dry-Run can be tried without touching the paper ledger", async () => {
  const { service, world } = setup({ series: { BTC: rising } });
  const status = await service.testDryRun({ symbol: "btc", side: "sell" });
  assert.deepEqual([world.sent[0].symbol, world.sent[0].side, world.sent[0].notionalUsd], ["BTC", "sell", 10]);
  assert.equal(status.ledger.trades.length, 0);
  await assert.rejects(service.testDryRun({ symbol: "COIN" }), /listede yok/);
});

test("a first start uses panic buying, a saved choice is kept", async () => {
  const fresh = setup({ files: { [CRYPTO_STATE_FILE]: null } });
  const status = await fresh.service.status();
  assert.equal(status.mode, "crypto_panic");
  assert.equal(status.modes[0].id, "crypto_panic");
  assert.equal((await setup().service.status()).mode, "crypto_breakout");
});
