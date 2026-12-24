import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(root, "apps/core/local-server.mjs");

async function availablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve).once("error", reject));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

function requestWithHost(port, pathname, host) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: pathname, method: "GET", headers: { Host: host } }, res => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
}

async function waitForServer(url, child) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error("Local server exited before responding");
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Local server did not become ready");
}

async function withServer(directory, run) {
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await waitForServer(url, child);
    await run({ port, url });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
  }
}

function snapshotPayload({ capturedAt, positions }) {
  return {
    schema: "atlas.portfolio-snapshot.v1",
    source: "midas-atlas-visible-table",
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt,
    receivedAt: capturedAt,
    positions
  };
}

test("performance API fails closed without an Atlas portfolio snapshot", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-compare-empty-"));
  try {
    await withServer(directory, async ({ port, url }) => {
      assert.equal(await requestWithHost(port, "/api/bot/performance", "evil.example"), 403);
      const status = await (await fetch(`${url}/api/bot/status`)).json();
      const performance = await (await fetch(`${url}/api/bot/performance`)).json();
      assert.equal(status.liveLocked, true);
      assert.equal(status.execution, "paper");
      assert.equal(status.portfolioComparison.available, false);
      assert.match(status.portfolioComparison.reason, /Mevcut portföy verisi bekleniyor/);
      assert.equal(status.portfolioComparison.portfolio, null);
      assert.equal(performance.liveLocked, true);
      assert.equal(performance.portfolioComparison.available, false);
      assert.equal(performance.portfolioComparison.freshness, "missing");
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("performance API compares USD positions and keeps TRY separate", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-compare-usd-"));
  const capturedAt = new Date().toISOString();
  await fs.writeFile(path.join(directory, "latest-atlas-snapshot.json"), JSON.stringify(snapshotPayload({
    capturedAt,
    positions: [
      { symbol: "AAPL", quantity: 2, price: 120, currency: "USD", averageCost: 100, positionValue: 240 },
      { symbol: "THYAO", quantity: 10, price: 300, currency: "TRY", averageCost: 250, positionValue: 3000 }
    ]
  })));
  try {
    await withServer(directory, async ({ url }) => {
      const performance = await (await fetch(`${url}/api/bot/performance`)).json();
      const comparison = performance.portfolioComparison;
      assert.equal(comparison.available, true);
      assert.equal(comparison.portfolio.currency, "USD");
      assert.equal(comparison.portfolio.marketValue, 240);
      assert.equal(comparison.portfolio.costBasis, 200);
      assert.equal(comparison.portfolio.returnPct, 20);
      assert.equal(comparison.tryPositionCount, 1);
      assert.match(comparison.tryNote, /TRY\/BIST/);
      assert.equal(comparison.capturedAt, capturedAt);
      assert.equal(typeof comparison.stale, "boolean");
      assert.equal(comparison.sleeve.scope, "sleeve");
      assert.equal(comparison.total.scope, "total");
      assert.equal(comparison.period, "since_cost");
      assert.equal(comparison.periodLabel, "Maliyet bazlı");
      assert.equal(Array.isArray(comparison.sleeves), true);
      assert.equal(comparison.sleeves.length >= 1, true);
      assert.equal(Number.isFinite(comparison.vsSleeve.alphaPctPoints), true);
      assert.equal(JSON.stringify(comparison.portfolio).includes("THYAO"), false);
      const status = await (await fetch(`${url}/api/bot/status`)).json();
      assert.equal(status.performancePeriod.default, "since_cost");
      assert.equal(status.portfolioComparison.periodLabel, "Maliyet bazlı");
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("performance API fails closed for 24h until snapshot history covers the window", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-compare-24h-"));
  const capturedAt = new Date().toISOString();
  await fs.writeFile(path.join(directory, "latest-atlas-snapshot.json"), JSON.stringify(snapshotPayload({
    capturedAt,
    positions: [
      { symbol: "AAPL", quantity: 2, price: 120, currency: "USD", averageCost: 100, positionValue: 240 }
    ]
  })));
  try {
    await withServer(directory, async ({ url }) => {
      const comparison = (await (await fetch(`${url}/api/bot/performance?period=24h`)).json()).portfolioComparison;
      assert.equal(comparison.available, false);
      assert.equal(comparison.period, "24h");
      assert.equal(comparison.periodLabel, "Son 24 saat");
      assert.match(comparison.reason, /Son 24 saat karşılaştırması için henüz yeterli geçmiş birikmedi/);
      assert.equal(comparison.vsTotal, null);
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("performance API uses recorded 1d history and keeps TRY out of USD totals", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-compare-1d-"));
  const now = Date.now();
  const startAt = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const capturedAt = new Date(now).toISOString();
  await fs.writeFile(path.join(directory, "latest-atlas-snapshot.json"), JSON.stringify(snapshotPayload({
    capturedAt,
    positions: [
      { symbol: "AAPL", quantity: 2, price: 120, currency: "USD", averageCost: 100, positionValue: 240, dailyReturn: 40, dailyPnl: 40 },
      { symbol: "THYAO", quantity: 10, price: 300, currency: "TRY", averageCost: 250, positionValue: 3000 }
    ]
  })));
  await fs.writeFile(path.join(directory, "daily-history.json"), JSON.stringify({
    AAPL: [
      { time: now - 2 * 24 * 60 * 60 * 1000, close: 100, adjusted: 100 },
      { time: now - 24 * 60 * 60 * 1000, close: 110, adjusted: 110 },
      { time: now, close: 120, adjusted: 120 }
    ]
  }));
  await fs.writeFile(path.join(directory, "performance-series.json"), JSON.stringify({
    schema: "atlas.performance-series.v1",
    bot: [
      { at: startAt, sleeves: { "sleeve-1": { equity: 100, capital: 100 } }, totalEquity: 100, totalCapital: 100 },
      { at: capturedAt, sleeves: { "sleeve-1": { equity: 100, capital: 100 } }, totalEquity: 100, totalCapital: 100 }
    ],
    portfolio: [
      { at: startAt, capturedAt: startAt, marketValue: 200, costBasis: 200, currency: "USD", positionCount: 1 },
      { at: capturedAt, capturedAt, marketValue: 240, costBasis: 200, currency: "USD", positionCount: 1 }
    ]
  }));
  try {
    await withServer(directory, async ({ url }) => {
      const payload = await (await fetch(`${url}/api/bot/performance?period=1d`)).json();
      const comparison = payload.portfolioComparison;
      assert.equal(payload.period, "1d");
      assert.equal(comparison.available, true);
      assert.equal(comparison.periodLabel, "1 Gün");
      assert.equal(comparison.method, "history_prices");
      assert.equal(comparison.portfolio.returnPct, 9.09);
      assert.equal(comparison.portfolio.marketValue, 240);
      assert.equal(comparison.portfolio.topWinner.symbol, "AAPL");
      assert.equal(comparison.portfolio.topWinner.periodReturnPct, 9.09);
      assert.equal(comparison.tryPositionCount, 1);
      assert.equal(JSON.stringify(comparison.portfolio).includes("THYAO"), false);
      assert.equal(Array.isArray(comparison.sleeves), true);
      assert.equal(comparison.sleeves[0].sleeveId, "sleeve-1");
      assert.equal(typeof comparison.windowLabel, "string");
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("performance API computes 1w from daily closes and ranks leaders by percent", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-compare-1w-"));
  const now = Date.now();
  const startAt = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
  const capturedAt = new Date(now).toISOString();
  const day = 24 * 60 * 60 * 1000;
  const bars = closes => closes.map((close, index) => ({
    time: now - (closes.length - 1 - index) * day,
    close,
    adjusted: close
  }));
  await fs.writeFile(path.join(directory, "latest-atlas-snapshot.json"), JSON.stringify(snapshotPayload({
    capturedAt,
    positions: [
      { symbol: "ANT", quantity: 10, price: 110, currency: "USD", averageCost: 50, positionValue: 1100, dailyPnl: 50, dailyReturn: 50 },
      { symbol: "NBIS", quantity: 10, price: 70, currency: "USD", averageCost: 90, positionValue: 700, dailyPnl: -50, dailyReturn: -50 },
      { symbol: "THYAO", quantity: 10, price: 300, currency: "TRY", averageCost: 250, positionValue: 3000 }
    ]
  })));
  await fs.writeFile(path.join(directory, "daily-history.json"), JSON.stringify({
    ANT: bars([100, 102, 104, 106, 108, 110]),
    NBIS: bars([80, 78, 76, 74, 72, 70])
  }));
  await fs.writeFile(path.join(directory, "performance-series.json"), JSON.stringify({
    schema: "atlas.performance-series.v1",
    bot: [
      { at: startAt, sleeves: { "sleeve-1": { equity: 100, capital: 100 } }, totalEquity: 100, totalCapital: 100 },
      { at: capturedAt, sleeves: { "sleeve-1": { equity: 100, capital: 100 } }, totalEquity: 100, totalCapital: 100 }
    ],
    portfolio: []
  }));
  try {
    await withServer(directory, async ({ url }) => {
      const comparison = (await (await fetch(`${url}/api/bot/performance?period=1w`)).json()).portfolioComparison;
      assert.equal(comparison.available, true);
      assert.equal(comparison.period, "1w");
      assert.equal(comparison.method, "history_prices");
      assert.equal(comparison.portfolio.topWinner.symbol, "ANT");
      assert.equal(comparison.portfolio.topLoser.symbol, "NBIS");
      assert.equal(comparison.portfolio.topWinner.periodReturnPct, 10);
      assert.equal(comparison.portfolio.topLoser.periodReturnPct, -12.5);
      assert.match(comparison.highlightsLabel, /1 Hafta öne çıkanları/);
      assert.equal(JSON.stringify(comparison.portfolio).includes("THYAO"), false);
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("performance API fails closed when USD cost basis is missing", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-compare-cost-"));
  const capturedAt = new Date().toISOString();
  await fs.writeFile(path.join(directory, "latest-atlas-snapshot.json"), JSON.stringify(snapshotPayload({
    capturedAt,
    positions: [
      { symbol: "AAPL", quantity: 2, price: 120, currency: "USD", averageCost: null, positionValue: 240 }
    ]
  })));
  try {
    await withServer(directory, async ({ url }) => {
      const comparison = (await (await fetch(`${url}/api/bot/status`)).json()).portfolioComparison;
      assert.equal(comparison.available, false);
      assert.match(comparison.reason, /maliyet tabanı okunamadı/);
      assert.equal(comparison.portfolio, null);
      assert.equal(comparison.vsSleeve, null);
    });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
