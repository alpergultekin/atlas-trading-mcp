import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const contentScript = await readFile(new URL("../apps/atlas-extension/content.js", import.meta.url), "utf8");

test("content.js tears down cleanly when chrome.runtime.sendMessage throws Extension context invalidated", () => {
  const listeners = [];
  let disconnected = 0;
  let clearedTimeouts = 0;
  let clearedIntervals = 0;
  const body = {
    querySelectorAll() { return []; }
  };
  const document = {
    body,
    querySelectorAll() { return []; }
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(listener) { listeners.push(listener); } },
      sendMessage() {
        throw new Error("Extension context invalidated.");
      }
    }
  };
  class MutationObserverMock {
    observe() {}
    disconnect() { disconnected += 1; }
  }
  const context = {
    document,
    chrome,
    location: { origin: "https://atlas.getmidas.com" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    MutationObserver: MutationObserverMock,
    setTimeout: () => 11,
    clearTimeout() { clearedTimeouts += 1; },
    setInterval: () => 22,
    clearInterval() { clearedIntervals += 1; },
    Node: { TEXT_NODE: 3 }
  };
  context.globalThis = context;
  vm.runInNewContext(contentScript, context);
  assert.equal(context.__atlasTradingBridgeInstalled, true);
  assert.doesNotThrow(() => listeners[0]({ type: "atlas:begin-capture" }));
  assert.equal(context.__atlasTradingBridgeInstalled, false);
  assert.ok(disconnected >= 1);
  assert.ok(clearedIntervals >= 1);
});
