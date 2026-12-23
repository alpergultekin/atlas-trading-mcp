import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createBroadScreener,
  screenBroadUniverse,
  usSymbolsFromPortfolio,
  usSymbolsFromQuotes
} from "../packages/core/broad-screener.mjs";
import { createBotService } from "../packages/core/bot-service.mjs";
import { US_EQUITY_UNIVERSE, US_ETF_UNIVERSE, isUsSymbol } from "../packages/core/us-universe.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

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

function trend(start, days, step) {
  return Array.from({ length: days }, (_, index) => start + index * step);
}

function historiesFor(symbols, factory) {
  const histories = {
    SPY: barsFromCloses(trend(100, 80, 0.15), { range: 0.3, volume: 40_000_000 }),
    QQQ: barsFromCloses(trend(90, 80, 0.18), { range: 0.3, volume: 30_000_000 })
  };
  for (const symbol of symbols) histories[symbol] = factory(symbol);
  return histories;
}

function swingLeader() {
  return barsFromCloses([
    ...trend(50, 60, 0.45),
    ...Array.from({ length: 20 }, (_, index) => 76.6 + (index % 3) * 0.04)
  ], { range: 0.18, volume: 4_000_000 });
}

function breakoutCoil() {
  return barsFromCloses([
    ...trend(70, 50, 0.5),
    ...Array.from({ length: 19 }, (_, index) => 95 + (index % 3) * 0.06),
    95.4
  ], {
    range: 0.12,
    volume: (index, total) => index === total - 1 ? 3_200_000 : 1_100_000
  });
}

function momentumRocket() {
  return barsFromCloses([
    ...trend(20, 60, 0.15),
    ...trend(29, 15, 0.7),
    40.2, 41.1, 42.4, 43.8, 45.5
  ], {
    range: 0.35,
    volume: (index, total) => index > total - 4 ? 6_000_000 : 1_200_000
  });
}

function laggard() {
  return barsFromCloses(trend(80, 80, -0.25), { range: 0.8, volume: 400_000 });
}

function etfLeader() {
  return barsFromCloses(trend(40, 80, 0.55), { range: 0.25, volume: 12_000_000 });
}

function megaLiquid() {
  return barsFromCloses(trend(100, 80, 0.12), { range: 0.35, volume: 25_000_000 });
}

test("US universe is broad, unique, and excludes BIST symbols", () => {
  assert.ok(US_EQUITY_UNIVERSE.length >= 100 && US_EQUITY_UNIVERSE.length <= 120);
  assert.equal(US_ETF_UNIVERSE.length, 20);
  assert.equal(new Set(US_EQUITY_UNIVERSE).size, US_EQUITY_UNIVERSE.length);
  assert.equal(isUsSymbol("THYAO", { market: "BIST", currency: "TRY" }), false);
  assert.equal(isUsSymbol("NVDA", { market: "US", currency: "USD" }), true);
  assert.deepEqual(usSymbolsFromPortfolio({
    positions: [
      { symbol: "NVDA", currency: "USD" },
      { symbol: "THYAO", currency: "TRY" },
      { symbol: "AAPL", currency: "USD" }
    ]
  }), ["NVDA", "AAPL"]);
  assert.deepEqual(usSymbolsFromQuotes({
    snapshot: { quotes: [{ symbol: "PLTR", market: "US", currency: "USD" }, { symbol: "GARAN", market: "BIST", currency: "TRY" }] }
  }), ["PLTR"]);
});

test("mode-specific broad screens pick different US shortlists with Turkish reasons", () => {
  const symbols = [...US_EQUITY_UNIVERSE, ...US_ETF_UNIVERSE];
  const histories = historiesFor(symbols, symbol => {
    if (["NVDA", "AVGO", "AMD", "ANET"].includes(symbol)) return breakoutCoil();
    if (["PLTR", "COIN", "MSTR", "SMCI", "HOOD"].includes(symbol)) return momentumRocket();
    if (["AAPL", "MSFT", "COST", "HD", "JPM"].includes(symbol)) return swingLeader();
    if (US_ETF_UNIVERSE.includes(symbol)) return symbol === "XLK" || symbol === "SMH" ? etfLeader() : megaLiquid();
    if (["SPY", "QQQ", "IWM"].includes(symbol)) return megaLiquid();
    return laggard();
  });

  const swing = screenBroadUniverse({ mode: "swing", histories });
  const breakout = screenBroadUniverse({ mode: "breakout", histories });
  const momentum = screenBroadUniverse({ mode: "momentum", histories });
  const sector = screenBroadUniverse({ mode: "sector", histories });
  const day = screenBroadUniverse({ mode: "day", histories });
  const trendHistories = historiesFor(symbols, symbol => {
    if (["NVDA", "AVGO", "AMD", "MSFT"].includes(symbol)) {
      return barsFromCloses(trend(40, 220, 0.32), { range: 0.4, volume: (index, total) => index === total - 1 ? 2_400_000 : 1_200_000 });
    }
    if (["AAPL", "MSFT", "COST", "HD", "JPM"].includes(symbol)) return swingLeader();
    return laggard();
  });
  const trendFollowing = screenBroadUniverse({ mode: "trend_following", histories: trendHistories });
  const aggressive = screenBroadUniverse({ mode: "aggressive_momentum", histories });

  for (const report of [swing, breakout, momentum, sector, day, trendFollowing, aggressive]) {
    assert.ok(report.shortlistCount >= 12 && report.shortlistCount <= 15, report.mode);
    assert.equal(report.candidates.every(item => isUsSymbol(item.symbol)), true);
    assert.equal(report.candidates.some(item => /THYAO|GARAN|\.IS/.test(item.symbol)), false);
    assert.equal(report.candidates.every(item => Array.isArray(item.reasons) && item.reasons.length && /[çğıöşüÇĞİÖŞÜ]|SMA|RVOL|ETF|gün|trend|hacim|zirve|likit|ivme|rejim|pullback|sıkış/i.test(item.reasons.join(" "))), true);
    assert.match(report.funnelSummary, /sıcak aday elendi/);
  }

  assert.equal(sector.candidates.every(item => US_ETF_UNIVERSE.includes(item.symbol)), true);
  assert.equal(day.candidates.every(item => ["SPY", "QQQ", "IWM", "NVDA", "TSLA", "AAPL", "MSFT", "AMZN", "META", "AMD", "GOOGL", "NFLX", "PLTR", "COIN", "AVGO"].includes(item.symbol)), true);
  assert.notDeepEqual(swing.shortlist, momentum.shortlist);
  assert.notDeepEqual(breakout.shortlist, sector.shortlist);
  assert.notDeepEqual(day.shortlist, swing.shortlist);
  assert.notDeepEqual(trendFollowing.shortlist, momentum.shortlist);
  assert.notDeepEqual(aggressive.shortlist, swing.shortlist);
  assert.notDeepEqual(aggressive.shortlist, trendFollowing.shortlist);
  assert.ok(trendFollowing.candidates.some(item => ["NVDA", "AVGO", "AMD", "MSFT"].includes(item.symbol)));
  assert.match(trendFollowing.candidates[0].reasons.join(" "), /EMA|SMA|trend|zirve|hacim|RVOL/i);
  assert.ok(momentum.candidates.some(item => ["PLTR", "COIN", "MSTR", "SMCI", "HOOD"].includes(item.symbol)));
  assert.ok(sector.candidates.some(item => item.symbol === "XLK" || item.symbol === "SMH"));
});

test("portfolio-first ordering keeps US holdings first and still scans when portfolio is empty", () => {
  const histories = historiesFor([...US_EQUITY_UNIVERSE, ...US_ETF_UNIVERSE], symbol => (
    ["AAPL", "MSFT", "NVDA"].includes(symbol) ? swingLeader() : laggard()
  ));
  const withPortfolio = screenBroadUniverse({
    mode: "swing",
    histories,
    portfolioSymbols: ["NVDA", "THYAO"],
    watchlistSymbols: ["PLTR"]
  });
  assert.equal(withPortfolio.candidates[0].symbol, "NVDA");
  assert.equal(withPortfolio.candidates[0].inPortfolio, true);
  assert.equal(withPortfolio.candidates[0].sourceTag, "portfolio");
  assert.ok(withPortfolio.portfolioPriorityCount >= 1);
  assert.match(withPortfolio.candidates[0].reasons.join(" "), /Portföy/);
  assert.equal(withPortfolio.candidates.some(item => item.symbol === "THYAO"), false);

  const disconnected = screenBroadUniverse({
    mode: "swing",
    histories,
    portfolioSymbols: [],
    watchlistSymbols: []
  });
  assert.ok(disconnected.shortlistCount >= 12);
  assert.equal(disconnected.portfolioPriorityCount, 0);
  assert.equal(disconnected.candidates.every(item => item.inPortfolio !== true), true);
});

test("broad screen caches per mode and bounds Yahoo concurrency", async () => {
  let fetches = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  const loadBars = async symbol => {
    fetches += 1;
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(resolve => setTimeout(resolve, 15));
    inFlight -= 1;
    if (symbol === "SPY" || symbol === "QQQ") return megaLiquid();
    if (["PLTR", "COIN", "NVDA"].includes(symbol)) return momentumRocket();
    return swingLeader();
  };
  const screener = createBroadScreener({ loadBars, ttlMs: 60_000, concurrency: 5, timeoutMs: 1000 });
  const first = await screener.screen({ mode: "momentum" });
  const firstFetches = fetches;
  assert.equal(first.cached, false);
  assert.ok(firstFetches > 20);
  assert.ok(maxInFlight <= 5);
  const second = await screener.screen({ mode: "momentum" });
  assert.equal(second.cached, true);
  assert.equal(fetches, firstFetches);
  const swing = await screener.screen({ mode: "swing" });
  assert.equal(swing.cached, false);
  assert.ok(fetches > firstFetches);
});

test("fast paper cycle only requests live quotes for the shortlist", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-funnel-"));
  const queried = [];
  const loadBars = async symbol => {
    if (symbol === "SPY" || symbol === "QQQ") return megaLiquid();
    if (["NVDA", "PLTR", "AAPL"].includes(symbol)) return momentumRocket();
    return laggard();
  };
  const bot = createBotService({
    directory,
    reader: async (name, fallback) => {
      try { return JSON.parse(await fs.readFile(path.join(directory, name), "utf8")); } catch { return fallback; }
    },
    writer: async (name, value) => {
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, name), JSON.stringify(value, null, 2));
    },
    nowFn: () => Date.parse("2026-12-21T15:00:00.000Z"),
    loadQuotes: async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
    loadPortfolio: async () => ({
      connected: true,
      snapshot: { positions: [{ symbol: "NVDA", quantity: 1, price: 140, positionValue: 140, currency: "USD" }] }
    }),
    loadBars,
    loadIntraday: async symbol => {
      queried.push(symbol);
      const price = 100;
      return {
        bars: Array.from({ length: 6 }, (_, index) => ({
          time: Date.parse("2026-12-21T14:30:00.000Z") + index * 5 * 60_000,
          date: "2026-12-21",
          minute: 570 + index * 5,
          open: price,
          high: price,
          low: price,
          close: price,
          volume: 1000
        })),
        quote: { price, capturedAt: "2026-12-21T15:00:00.000Z", ageMs: 400, stale: false, currency: "USD" }
      };
    }
  });
  await bot.ready();
  await bot.putPolicy(DEFAULT_RISK_POLICY);
  await bot.setMode("momentum");
  const started = await bot.start();
  const unique = [...new Set(queried)];
  assert.ok(unique.length <= 16, `fast cycle queried ${unique.length} symbols`);
  assert.ok(unique.length < US_EQUITY_UNIVERSE.length);
  assert.ok(started.pipeline.broadUniverseCount >= 100);
  assert.ok(started.pipeline.shortlistCount >= 12);
  assert.ok(started.pipeline.portfolioPriorityCount >= 1);
  assert.equal(started.pipeline.candidates[0].symbol, "NVDA");
  assert.equal(started.pipeline.candidates[0].inPortfolio, true);
  assert.match(started.pipeline.funnelSummary, /portföy öncelikli/);
  assert.ok(started.pipeline.candidates.every(item => item.neden || item.reasons?.length));
  await fs.rm(directory, { recursive: true, force: true });
});
