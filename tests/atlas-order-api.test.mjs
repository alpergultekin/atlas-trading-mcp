import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createBotService } from "../packages/core/bot-service.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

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

test("atlas order APIs stay localhost and Origin protected", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-order-api-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  const headers = { "Content-Type": "application/json", Origin: url };
  try {
    await waitForServer(url, child);
    assert.equal(await requestWithHost(port, "/api/atlas/orders", "evil.example"), 403);
    assert.equal(await requestWithHost(port, "/api/atlas/order-panel-schema", `127.0.0.1:${port}`), 200);
    const postWithoutOrigin = await fetch(`${url}/api/atlas/order-panel-schema`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ requestProbe: true })
    });
    assert.equal(postWithoutOrigin.status, 403);
    const claimWithoutOrigin = await fetch(`${url}/api/atlas/orders/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    assert.equal(claimWithoutOrigin.status, 403);
    const saved = await fetch(`${url}/api/atlas/order-panel-schema`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        pageOrigin: "https://atlas.getmidas.com",
        capturedAt: "2026-12-23T12:00:00.000Z",
        candidates: [
          { tag: "span", text: "AAPL", selector: "#symbol", kinds: ["symbol"] },
          { tag: "button", text: "Al", selector: "#al", kinds: ["buy"] },
          { tag: "button", text: "Sat", selector: "#sat", kinds: ["sell"] },
          { tag: "input", placeholder: "Tutar", selector: "#tutar", kinds: ["amount"] },
          { tag: "span", text: "$10", selector: "#price", kinds: ["price"] },
          { tag: "button", text: "Emri Gönder", selector: "#gonder", kinds: ["submit"] }
        ]
      })
    });
    assert.equal(saved.status, 200);
    const schema = await saved.json();
    assert.equal(schema.calibrated, true);
    const disk = JSON.parse(await fs.readFile(path.join(directory, "order-panel-schema.json"), "utf8"));
    assert.equal(disk.selectors.buyTabSelector, "#al");
    const dry = await fetch(`${url}/api/atlas/orders/test-dry-run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ symbol: "AAPL", side: "buy", notionalUsd: 5, expectedPrice: 10 })
    });
    assert.equal(dry.status, 200);
    const order = await dry.json();
    assert.equal(order.mode, "browser_dry_run");
    const claimed = await fetch(`${url}/api/atlas/orders/claim`, { method: "POST", headers, body: "{}" });
    assert.equal(claimed.status, 200);
    const claimedBody = await claimed.json();
    assert.equal(claimedBody.order.clientOrderId, order.clientOrderId);
    const claimedAgain = await fetch(`${url}/api/atlas/orders/claim`, { method: "POST", headers, body: "{}" });
    assert.equal((await claimedAgain.json()).order, null);
    const reported = await fetch(`${url}/api/atlas/orders/${order.clientOrderId}/result`, {
      method: "POST",
      headers,
      body: JSON.stringify({ status: "dry_run_ok", reason: "Dry-Run tamam · gönder tuşuna basılmadı", trace: [{ step: "dry-run", ok: true, detail: "tıklanmadı" }] })
    });
    assert.equal(reported.status, 200);
    const listed = await (await fetch(`${url}/api/atlas/orders`)).json();
    assert.equal(listed.orders[0].status, "dry_run_ok");
    const extensionClaim = await fetch(`${url}/api/atlas/orders/claim`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: `chrome-extension://${"a".repeat(32)}` },
      body: "{}"
    });
    assert.equal(extensionClaim.status, 200);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("only one sleeve may be browser_live and existing sleeves stay paper", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-live-sleeve-"));
  const files = store(directory);
  const bot = createBotService({
    directory,
    ...files,
    loadQuotes: async () => ({ connected: false, stale: true, snapshot: null }),
    loadBars: async () => [],
    loadIntraday: async () => null
  });
  await bot.ready();
  const status = await bot.status();
  assert.equal(status.sleeves[0].executionMode, "paper");
  assert.equal(status.liveLocked, true);
  await bot.saveOrderPanelSchema({
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt: "2026-12-23T12:00:00.000Z",
    confirmed: true,
    selectors: {
      symbolSelector: "#symbol",
      buyTabSelector: "#al",
      sellTabSelector: "#sat",
      amountInputSelector: "#tutar",
      priceSelector: "#price",
      submitButtonSelector: "#gonder"
    }
  });
  await bot.createSleeve({ name: "Ikinci", mode: "swing", capital: 1000, maxOrderValue: 100 });
  await bot.updateSleeve("sleeve-1", { executionMode: "browser_live" });
  await assert.rejects(() => bot.updateSleeve("sleeve-2", { executionMode: "browser_live" }), /yalnızca 1 kova/);
  await bot.updateSleeve("sleeve-2", { executionMode: "browser_dry_run" });
  const next = await bot.status();
  assert.equal(next.sleeves.find(item => item.id === "sleeve-1").executionMode, "browser_live");
  assert.equal(next.sleeves.find(item => item.id === "sleeve-2").executionMode, "browser_dry_run");
  await bot.setKillSwitch({ enabled: true });
  await bot.testDryRun({ symbol: "AAPL", notionalUsd: 5, expectedPrice: 10 }).then(
    () => { throw new Error("kill switch should block dry-run"); },
    error => assert.match(String(error.message), /Kill Switch/)
  );
  await fs.rm(directory, { recursive: true, force: true });
});

test("concurrent order-panel schema POSTs never hit ENOENT rename races", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-order-schema-race-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  const headers = { "Content-Type": "application/json", Origin: url };
  const payload = index => ({
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt: "2026-12-24T09:34:08.000Z",
    candidates: [
      { tag: "span", text: "AAPL", selector: "[data-testid='symbol']", kinds: ["symbol"] },
      { tag: "button", text: "Al", selector: "[data-gtm-handle='order-side-switch'][id$='-trigger-buy']", kinds: ["buy"] },
      { tag: "button", text: "Sat", selector: "[data-gtm-handle='order-side-switch'][id$='-trigger-sell']", kinds: ["sell"] },
      { tag: "input", placeholder: "0", nearbyText: "Adet", selector: "form input[placeholder='0']", kinds: ["amount"] },
      { tag: "span", text: "$190.25", selector: "[data-chart-instrument-price]", kinds: ["price"] },
      { tag: "button", text: "Emir ver", selector: "[data-gtm-handle='order-submit']", kinds: ["submit"] }
    ],
    probeRequested: index % 2 === 0
  });
  try {
    await waitForServer(url, child);
    const responses = await Promise.all(Array.from({ length: 16 }, (_, index) => fetch(`${url}/api/atlas/order-panel-schema`, {
      method: "POST",
      headers,
      body: JSON.stringify(payload(index))
    })));
    const bodies = await Promise.all(responses.map(async response => ({ status: response.status, body: await response.json() })));
    assert.equal(bodies.every(item => item.status === 200), true, JSON.stringify(bodies.map(item => item.body)));
    assert.equal(bodies.some(item => /ENOENT|order-panel-schema\.json\.tmp/.test(JSON.stringify(item.body))), false);
    const disk = JSON.parse(await fs.readFile(path.join(directory, "order-panel-schema.json"), "utf8"));
    assert.equal(disk.schema, "atlas.order-panel-probe.v1");
    const leftovers = (await fs.readdir(directory)).filter(name => name.includes(".tmp"));
    assert.deepEqual(leftovers, []);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("risk policy defaults keep live guardrails conservative", async () => {
  const { normalizeRiskPolicy } = await import("../packages/core/risk-policy.mjs");
  const policy = normalizeRiskPolicy();
  assert.equal(policy.liveGuardrails.maxLiveOrderValue, 10);
  assert.equal(policy.liveGuardrails.maxLiveOrdersPerDay, 3);
  assert.equal(policy.liveGuardrails.maxSlippagePercent, 0.5);
  assert.equal(policy.liveGuardrails.requireDomCalibration, true);
  assert.throws(() => normalizeRiskPolicy({ liveGuardrails: { maxLiveOrderValue: 0 } }), /canlı emir/);
  assert.equal(DEFAULT_RISK_POLICY.liveGuardrails.maxLiveOrderValue, 10);
});
