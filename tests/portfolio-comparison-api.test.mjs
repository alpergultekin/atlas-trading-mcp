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
      assert.equal(Number.isFinite(comparison.vsSleeve.alphaPctPoints), true);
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
