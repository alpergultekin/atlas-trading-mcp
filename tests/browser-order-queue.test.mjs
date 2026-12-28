import test from "node:test";
import assert from "node:assert/strict";
import { createBrowserOrderQueue } from "../packages/core/browser-order-queue.mjs";
import { createBrowserOrderExecutor, liveGuardrailBlock, resolveExecutor } from "../packages/core/executors.mjs";
import { runBrowserOrder } from "../packages/core/browser-order-runner.mjs";
import { DEFAULT_LIVE_GUARDRAILS } from "../packages/core/risk-policy.mjs";

function memoryStore() {
  const files = new Map();
  return {
    reader: async (name, fallback) => (files.has(name) ? structuredClone(files.get(name)) : fallback),
    writer: async (name, value) => { files.set(name, structuredClone(value)); }
  };
}

test("browser order queue is idempotent and expires after 30s TTL", async () => {
  let now = Date.parse("2026-12-23T12:00:00.000Z");
  const store = memoryStore();
  const queue = createBrowserOrderQueue({ ...store, nowFn: () => now, ttlMs: 30_000 });
  const first = await queue.enqueue({
    clientOrderId: "bo_same",
    sleeveId: "sleeve-1",
    mode: "browser_dry_run",
    symbol: "AAPL",
    side: "buy",
    notionalUsd: 5,
    quantity: 0.02,
    expectedPrice: 190,
    maxSlippagePercent: 0.5
  });
  const again = await queue.enqueue({
    clientOrderId: "bo_same",
    sleeveId: "sleeve-1",
    mode: "browser_dry_run",
    symbol: "AAPL",
    side: "buy",
    notionalUsd: 5,
    expectedPrice: 190
  });
  assert.equal(first.duplicate, false);
  assert.equal(again.duplicate, true);
  const claimed = await queue.claim();
  assert.equal(claimed.clientOrderId, "bo_same");
  assert.equal(claimed.status, "claimed");
  const empty = await queue.claim();
  assert.equal(empty, null);
  await assert.rejects(() => queue.report("bo_same", { status: "dry_run_ok", reason: "ok" }).then(() => queue.report("bo_same", { status: "dry_run_ok", reason: "again" })), /daha önce|ikinci/);

  now += 31_000;
  const stale = await queue.enqueue({
    clientOrderId: "bo_stale",
    mode: "browser_dry_run",
    symbol: "MSFT",
    side: "sell",
    notionalUsd: 5,
    expectedPrice: 400
  });
  now += 31_000;
  const listed = await queue.list();
  assert.equal(listed.find(item => item.clientOrderId === stale.order.clientOrderId).status, "expired");
  assert.equal(await queue.claim(), null);
});

test("Kill Switch cancels pending and claimed browser orders", async () => {
  const queue = createBrowserOrderQueue({ ...memoryStore(), nowFn: () => Date.parse("2026-12-23T12:00:00.000Z") });
  await queue.enqueue({ clientOrderId: "bo_pending", mode: "browser_live", symbol: "AAPL", side: "buy", notionalUsd: 5, expectedPrice: 10 });
  await queue.enqueue({ clientOrderId: "bo_claimed", mode: "browser_dry_run", symbol: "NVDA", side: "buy", notionalUsd: 5, expectedPrice: 10 });
  await queue.claim();
  const canceled = await queue.cancelOpen();
  assert.equal(canceled.length, 1);
  const listed = await queue.list();
  // The claimed live order may already have been clicked, so its result stays unknown.
  assert.equal(listed.find(item => item.clientOrderId === "bo_pending").status, "submitted");
  assert.equal(listed.find(item => item.clientOrderId === "bo_claimed").status, "canceled");
  assert.equal(await queue.claim(), null);
});

test("live guardrails fail closed with Turkish reasons", async () => {
  const schema = { selectors: { buyTabSelector: "#al", amountInputSelector: "#tutar", submitButtonSelector: "#gonder" }, calibrated: true };
  assert.match(liveGuardrailBlock({
    mode: "browser_live",
    notionalUsd: 25,
    liveGuardrails: DEFAULT_LIVE_GUARDRAILS,
    schema,
    liveOrdersToday: 0
  }), /limiti aşıldı/);
  assert.match(liveGuardrailBlock({
    mode: "browser_live",
    notionalUsd: 5,
    liveGuardrails: DEFAULT_LIVE_GUARDRAILS,
    schema,
    liveOrdersToday: 3
  }), /Günlük canlı emir/);
  assert.match(liveGuardrailBlock({
    mode: "browser_live",
    notionalUsd: 5,
    liveGuardrails: DEFAULT_LIVE_GUARDRAILS,
    schema: { selectors: {} },
    liveOrdersToday: 0
  }), /DOM kalibrasyonu/);
  assert.match(liveGuardrailBlock({
    mode: "browser_live",
    notionalUsd: 5,
    killSwitch: true,
    liveGuardrails: DEFAULT_LIVE_GUARDRAILS,
    schema,
    liveOrdersToday: 0
  }), /Kill Switch/);
  assert.equal(liveGuardrailBlock({ mode: "browser_dry_run", notionalUsd: 5000 }), null);

  const queue = createBrowserOrderQueue(memoryStore());
  const executor = createBrowserOrderExecutor({
    queue,
    mode: "browser_live",
    getPolicy: async () => ({ killSwitch: false, liveGuardrails: DEFAULT_LIVE_GUARDRAILS }),
    getSchema: async () => ({ selectors: {} })
  });
  await assert.rejects(() => executor.execute({
    order: { symbol: "AAPL", side: "buy", notionalUsd: 5, quantity: 1, price: 10 }
  }), /DOM kalibrasyonu/);
  assert.equal(resolveExecutor("paper").id, "paper");
  assert.throws(() => resolveExecutor("broker"), /BrokerExecutor|devre dışı/);
});

test("dry-run runner never clicks submit or confirm", async () => {
  const clicks = [];
  const adapter = {
    origin: () => "https://atlas.getmidas.com",
    async readText(selector) {
      if (selector === "#symbol") return "AAPL";
      if (selector === "#price") return "$100.00";
      return "";
    },
    async exists() { return true; },
    async click(selector) { clicks.push(selector); },
    async fill() {},
    async readValue() { return "5"; },
    async isEnabled() { return true; }
  };
  const result = await runBrowserOrder({
    order: {
      mode: "browser_dry_run",
      symbol: "AAPL",
      side: "buy",
      notionalUsd: 5,
      quantity: 0.05,
      expectedPrice: 100,
      maxSlippagePercent: 0.5
    },
    schema: {
      selectors: {
        symbolSelector: "#symbol",
        buyTabSelector: "#al",
        sellTabSelector: "#sat",
        amountInputSelector: "#tutar",
        priceSelector: "#price",
        submitButtonSelector: "#gonder",
        confirmButtonSelector: "#onayla"
      }
    },
    adapter
  });
  assert.equal(result.status, "dry_run_ok");
  assert.equal(result.clickedSubmit, false);
  assert.equal(clicks.includes("#gonder"), false);
  assert.equal(clicks.includes("#onayla"), false);
  assert.equal(clicks.includes("#al"), true);
});

test("runner aborts on symbol mismatch or slippage without submit", async () => {
  const clicks = [];
  const adapter = {
    origin: () => "https://atlas.getmidas.com",
    async readText(selector) {
      if (selector === "#symbol") return "MSFT";
      if (selector === "#price") return "$110.00";
      return "";
    },
    async exists() { return true; },
    async click(selector) { clicks.push(selector); },
    async fill() {},
    async readValue() { return "5"; },
    async isEnabled() { return true; }
  };
  const mismatch = await runBrowserOrder({
    order: { mode: "browser_live", symbol: "AAPL", side: "buy", notionalUsd: 5, expectedPrice: 100, maxSlippagePercent: 0.5 },
    schema: { selectors: { symbolSelector: "#symbol", buyTabSelector: "#al", amountInputSelector: "#tutar", priceSelector: "#price", submitButtonSelector: "#gonder" } },
    adapter
  });
  assert.equal(mismatch.status, "rejected");
  assert.match(mismatch.neden, /sembol/);
  assert.equal(clicks.includes("#gonder"), false);

  adapter.readText = async selector => (selector === "#symbol" ? "AAPL" : "$110.00");
  const slip = await runBrowserOrder({
    order: { mode: "browser_live", symbol: "AAPL", side: "buy", notionalUsd: 5, expectedPrice: 100, maxSlippagePercent: 0.5 },
    schema: { selectors: { symbolSelector: "#symbol", buyTabSelector: "#al", amountInputSelector: "#tutar", priceSelector: "#price", submitButtonSelector: "#gonder" } },
    adapter
  });
  assert.equal(slip.status, "rejected");
  assert.match(slip.neden, /sapması/);
  assert.equal(clicks.includes("#gonder"), false);
});

test("the live value cap limits buys but not sells", () => {
  const rails = { maxLiveOrderValue: 20, maxLiveOrdersPerDay: 3, requireDomCalibration: false };
  const block = (side, extra = {}) => liveGuardrailBlock({ mode: "browser_live", side, notionalUsd: 21, liveGuardrails: rails, ...extra });
  assert.match(block("buy"), /tutarı limiti/);
  assert.match(block(undefined), /tutarı limiti/);
  assert.equal(block("sell"), null);
  assert.equal(block("stop"), null);
  assert.match(block("sell", { killSwitch: true }), /Kill Switch/);
  assert.match(block("buy", { notionalUsd: 5, liveOrdersToday: 3 }), /Günlük/);
  assert.equal(block("sell", { liveOrdersToday: 3 }), null);
});

test("sells do not use up the daily live buy allowance", async () => {
  const queue = createBrowserOrderQueue({ ...memoryStore(), nowFn: () => Date.parse("2026-12-23T12:00:00.000Z") });
  const base = { mode: "browser_live", symbol: "AAPL", notionalUsd: 5, expectedPrice: 10 };
  await queue.enqueue({ ...base, clientOrderId: "bo_buy", side: "buy" });
  await queue.enqueue({ ...base, clientOrderId: "bo_sell", side: "sell" });
  assert.equal(queue.liveOrdersToday("2026-12-23"), 1);
});

test("a crypto order keeps its asset class and can never be live", async () => {
  const store = memoryStore();
  const queue = createBrowserOrderQueue({ ...store });
  const order = { mode: "browser_dry_run", symbol: "BTC", side: "buy", notionalUsd: 5, expectedPrice: 90_000 };
  assert.equal((await queue.enqueue(order)).order.assetClass, "stock");
  assert.equal((await queue.enqueue({ ...order, assetClass: "crypto" })).order.assetClass, "crypto");
  assert.deepEqual((await createBrowserOrderQueue({ ...store }).list()).map(item => item.assetClass).sort(), ["crypto", "stock"]);
  await assert.rejects(() => queue.enqueue({ ...order, assetClass: "crypto", mode: "browser_live" }), /Kripto.*canlı/);
  await assert.rejects(() => queue.enqueue({ ...order, assetClass: "coin" }), /varlık türü/);
});

test("a crypto Dry-Run never overlaps another order and lets stock orders go first", async () => {
  let now = Date.parse("2026-12-27T12:00:00.000Z");
  const queue = createBrowserOrderQueue({ ...memoryStore(), nowFn: () => now });
  const order = { mode: "browser_dry_run", side: "buy", notionalUsd: 5, expectedPrice: 100, expiresAt: "2026-12-27T12:05:00.000Z" };
  for (const symbol of ["BTC", "ETH"]) await queue.enqueue({ ...order, clientOrderId: symbol, symbol, assetClass: "crypto" });
  await queue.enqueue({ ...order, clientOrderId: "AAPL", symbol: "AAPL" });
  assert.equal((await queue.claim()).symbol, "AAPL");
  assert.equal(await queue.claim(), null);
  await queue.report("AAPL", { status: "dry_run_ok" });
  assert.equal((await queue.claim()).symbol, "BTC");
  await queue.enqueue({ ...order, clientOrderId: "MSFT", symbol: "MSFT" });
  assert.equal(await queue.claim(), null);
  // An extension that died must not block the screen for long.
  now += 61_000;
  assert.equal((await queue.claim()).symbol, "MSFT");
});
