import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const backgroundScript = await readFile(new URL("../apps/atlas-extension/background.js", import.meta.url), "utf8");

function createChromeMock() {
  const listeners = [];
  const store = {};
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
          if (Array.isArray(keys)) {
            return Object.fromEntries(keys.map(key => [key, store[key]]));
          }
          if (typeof keys === "string") return { [keys]: store[keys] };
          return { ...store };
        },
        async set(values) {
          Object.assign(store, values);
        }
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
      async query() { return []; },
      async get() { return { id: 1, url: "https://atlas.getmidas.com/" }; },
      async sendMessage() {}
    },
    scripting: {
      async executeScript() {}
    }
  };
  return { chrome, listeners, store };
}

function dispatch(listener, message, sender) {
  return new Promise(resolve => {
    const returned = listener(message, sender, resolve);
    if (returned !== true) {
      // sendResponse may already have been called synchronously.
    }
  });
}

test("background.js ignores no-table from an empty tab when fresh quotes were recently forwarded", async () => {
  const { chrome, listeners, store } = createChromeMock();
  let now = 1_700_000_000_000;
  const context = {
    chrome,
    URL,
    Date: class extends Date {
      constructor(...args) {
        super(...(args.length ? args : [now]));
      }
      static now() { return now; }
    },
    setInterval() { return 1; },
    clearInterval() {},
    console
  };
  context.globalThis = context;
  vm.runInNewContext(backgroundScript, context);
  await new Promise(resolve => setTimeout(resolve, 0));
  const listener = listeners[0];
  assert.equal(typeof listener, "function");

  const sender = { url: "https://atlas.getmidas.com/watchlist" };
  await dispatch(listener, {
    type: "atlas:visible-snapshot",
    payload: {
      schema: "atlas.visible-quotes.v1",
      pageOrigin: "https://atlas.getmidas.com",
      capturedAt: new Date(now).toISOString(),
      headers: ["Symbol", "Price"],
      rows: [["NVDA", "140.25"]]
    }
  }, sender);

  store.bridgeStatus = { status: "connected", detail: "Visible Atlas quotes received locally", updatedAt: new Date(now).toISOString() };

  listener({ type: "atlas:bridge-status", status: "no-table" }, { url: "https://atlas.getmidas.com/empty" }, () => {});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.notEqual(store.bridgeStatus?.status, "no-table");
  assert.equal(store.bridgeStatus?.status, "connected");

  now += 31_000;
  listener({ type: "atlas:bridge-status", status: "no-table" }, { url: "https://atlas.getmidas.com/empty" }, () => {});
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(store.bridgeStatus?.status, "no-table");
});
