import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const backgroundScript = await readFile(new URL("../apps/atlas-extension/background.js", import.meta.url), "utf8");
const popupScript = await readFile(new URL("../apps/atlas-extension/popup.js", import.meta.url), "utf8");

function createChromeMock({ sendMessageImpl, executeScriptImpl } = {}) {
  const listeners = [];
  const store = { captureActive: true, captureTabIds: [1] };
  const executeCalls = [];
  const sendCalls = [];
  const port = {
    onMessage: { addListener() {} },
    onDisconnect: { addListener() {} },
    postMessage() {},
    disconnect() {}
  };
  const chrome = {
    storage: {
      local: {
        async get(keys) {
          if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, store[key]]));
          if (typeof keys === "string") return { [keys]: store[keys] };
          return { ...store };
        },
        async set(values) { Object.assign(store, values); }
      }
    },
    runtime: {
      lastError: null,
      onMessage: { addListener(listener) { listeners.push(listener); } },
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      connectNative() { return port; }
    },
    alarms: {
      onAlarm: { addListener() {} },
      async create() {},
      async clear() {}
    },
    tabs: {
      onRemoved: { addListener() {} },
      onUpdated: { addListener() {} },
      async query() { return [{ id: 1, url: "https://atlas.getmidas.com/" }]; },
      async get() { return { id: 1, url: "https://atlas.getmidas.com/" }; },
      async sendMessage(tabId, message) {
        sendCalls.push({ tabId, message });
        if (sendMessageImpl) return sendMessageImpl(tabId, message, sendCalls.length);
        if (message?.type === "atlas:probe-order-panel") {
          return {
            ok: true,
            report: {
              schema: "atlas.order-panel-probe.v1",
              pageOrigin: "https://atlas.getmidas.com",
              capturedAt: "2026-12-24T09:00:00.000Z",
              candidates: [
                { tag: "button", text: "Al", selector: "#al", kinds: ["buy"] },
                { tag: "input", placeholder: "Tutar", selector: "#tutar", kinds: ["amount"] },
                { tag: "button", text: "Emri Gönder", selector: "#gonder", kinds: ["submit"] }
              ]
            }
          };
        }
        return { ok: true };
      }
    },
    scripting: {
      async executeScript(details) {
        executeCalls.push(details);
        if (executeScriptImpl) return executeScriptImpl(details);
      }
    }
  };
  return { chrome, listeners, store, executeCalls, sendCalls };
}

function dispatch(listener, message, sender = {}) {
  return new Promise(resolve => {
    listener(message, sender, resolve);
  });
}

async function waitFor(predicate, timeoutMs = 1000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error("timed out");
}

test("background.js probes once, cools down, injects only when the receiver is missing, and clears probeRequested", async () => {
  const posts = [];
  let probeRequested = true;
  let now = 1_700_000_000_000;
  let probeAttempts = 0;
  const { chrome, listeners, executeCalls, sendCalls } = createChromeMock({
    sendMessageImpl: async (_tabId, message) => {
      if (message?.type === "atlas:probe-order-panel") {
        probeAttempts += 1;
        if (probeAttempts === 1) {
          throw new Error("Could not establish connection. Receiving end does not exist.");
        }
        return {
          ok: true,
          report: {
            schema: "atlas.order-panel-probe.v1",
            pageOrigin: "https://atlas.getmidas.com",
            capturedAt: "2026-12-24T09:00:00.000Z",
            candidates: [
              { tag: "button", text: "Al", selector: "#al", kinds: ["buy", "submit"] },
              { tag: "input", inputMode: "decimal", nearbyText: "Tutar", selector: "#tutar", kinds: ["amount"] },
              { tag: "button", text: "Al", selector: "#submit", kinds: ["submit"] }
            ]
          }
        };
      }
      return { ok: true };
    }
  });
  const intervals = [];
  const context = {
    chrome,
    URL,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [now])); }
      static now() { return now; }
    },
    setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
    clearInterval() {},
    setTimeout,
    clearTimeout,
    fetch: async (url, options = {}) => {
      const pathname = new URL(url).pathname;
      if (pathname === "/api/atlas/order-panel-schema" && (!options.method || options.method === "GET")) {
        return { ok: true, json: async () => ({ probeRequested, detectedCount: probeRequested ? 0 : 6, selectors: {} }) };
      }
      if (pathname === "/api/atlas/order-panel-schema" && options.method === "POST") {
        const body = JSON.parse(options.body);
        posts.push(body);
        probeRequested = body.probeRequested === true;
        return { ok: true, json: async () => ({ probeRequested, detectedCount: 6, selectors: { amountInputSelector: "#tutar" } }) };
      }
      if (pathname === "/api/atlas/orders") {
        return { ok: true, json: async () => ({ claimed: 0 }) };
      }
      if (pathname === "/api/atlas/orders/claim") {
        return { ok: true, json: async () => ({ order: null }) };
      }
      return { ok: false, json: async () => ({ error: "unexpected" }) };
    },
    console
  };
  context.globalThis = context;
  vm.runInNewContext(backgroundScript, context);
  await new Promise(resolve => setTimeout(resolve, 0));

  await waitFor(() => intervals.some(item => item.ms === 1500));
  const orderPoll = intervals.find(item => item.ms === 1500);
  assert.equal(typeof orderPoll?.fn, "function");
  orderPoll.fn();
  await waitFor(() => posts.some(body => body.probeRequested === false && Array.isArray(body.candidates)));
  assert.equal(executeCalls.length, 1);
  assert.equal(probeRequested, false);

  probeRequested = true;
  const probesBefore = sendCalls.filter(call => call.message?.type === "atlas:probe-order-panel").length;
  orderPoll.fn();
  await new Promise(resolve => setTimeout(resolve, 30));
  const probesAfterCooldownSkip = sendCalls.filter(call => call.message?.type === "atlas:probe-order-panel").length;
  assert.equal(probesAfterCooldownSkip, probesBefore);

  now += 10_000;
  orderPoll.fn();
  await waitFor(() => sendCalls.filter(call => call.message?.type === "atlas:probe-order-panel").length === probesBefore + 1);
  assert.equal(executeCalls.length, 1);

  const popupResult = await dispatch(listeners[0], { type: "atlas:probe-order-panel", tabId: 1 });
  assert.equal(popupResult.ok, true);
  assert.equal(popupResult.detectedCount, 6);
  assert.equal(popupResult.selectorTotal, 7);
});

test("background.js clears probeRequested when the probe POST fails", async () => {
  const posts = [];
  const { chrome, listeners } = createChromeMock();
  const context = {
    chrome,
    URL,
    Date,
    setInterval() { return 1; },
    clearInterval() {},
    setTimeout,
    clearTimeout,
    fetch: async (url, options = {}) => {
      const pathname = new URL(url).pathname;
      if (pathname === "/api/atlas/order-panel-schema" && options.method === "POST") {
        const body = JSON.parse(options.body);
        posts.push(body);
        if (Array.isArray(body.candidates)) {
          return { ok: false, json: async () => ({ error: "Kalibrasyon kaydedilemedi" }) };
        }
        return { ok: true, json: async () => ({ probeRequested: false, detectedCount: 0 }) };
      }
      return { ok: true, json: async () => ({ probeRequested: true }) };
    },
    console
  };
  context.globalThis = context;
  vm.runInNewContext(backgroundScript, context);
  await new Promise(resolve => setTimeout(resolve, 0));
  const result = await dispatch(listeners[0], { type: "atlas:probe-order-panel", tabId: 1 });
  assert.equal(result.ok, false);
  assert.match(String(result.error), /Kalibrasyon|Yerel API|kaydedilemedi/);
  assert.equal(posts.some(body => body.probeRequested === false && !body.candidates), true);
});

test("popup.js waits for the probe result and reports the detected selector count", () => {
  assert.match(popupScript, /detectedCount/);
  assert.match(popupScript, /seçici bulundu/);
  assert.match(popupScript, /atlas:probe-order-panel/);
  assert.match(backgroundScript, /PROBE_COOLDOWN_MS = 10_000/);
  assert.match(backgroundScript, /Receiving end does not exist/);
  assert.match(backgroundScript, /probeRequested: false/);
});
