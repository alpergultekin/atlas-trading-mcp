import test from "node:test";
import assert from "node:assert/strict";
import { cryptoTargets, getCryptoMode } from "../packages/core/crypto/modes.mjs";
import { runCryptoBacktest } from "../packages/core/crypto/backtest.mjs";
import { completedCloses, createCryptoPaperService, CRYPTO_STATE_FILE, CRYPTO_UNIVERSE } from "../packages/core/crypto/service.mjs";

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
  const world = { now: NOW, series, quotes: {}, files, writes: 0 };
  const service = createCryptoPaperService({
    nowFn: () => world.now,
    reader: async (name, fallback) => structuredClone(world.files[name] ?? fallback),
    writer: async (name, value) => { world.files[name] = structuredClone(value); world.writes += 1; },
    loadDaily: async symbol => bars(world.series[symbol] || flat, world.now),
    loadQuote: async symbol => symbol in world.quotes ? world.quotes[symbol]
      : { price: (world.series[symbol] || flat).at(-1), capturedAt: new Date(world.now - 60_000).toISOString() }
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

test("only the paper stage can be selected and settings are validated", async () => {
  const { service, world } = setup({ series: { BTC: rising } });
  for (const stage of ["browser_dry_run", "browser_live"]) await assert.rejects(service.configure({ stage }), /yalnızca paper/);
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
