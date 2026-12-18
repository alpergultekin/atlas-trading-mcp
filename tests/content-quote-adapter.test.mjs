import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const contentScript = await readFile(new URL("../apps/atlas-extension/content.js", import.meta.url), "utf8");

function makeNode({ tag = "DIV", text = "", ariaLabel = null, role = null, width = 500, height = 36 } = {}) {
  return {
    tagName: tag,
    innerText: text,
    textContent: text,
    children: [],
    parentElement: null,
    getAttribute(name) {
      if (name === "aria-label") return ariaLabel;
      if (name === "role") return role;
      return null;
    },
    getBoundingClientRect() { return { x: 0, y: 0, left: 0, right: width, top: 0, bottom: height, width, height }; },
    querySelectorAll(selector) {
      if (selector === "[aria-label]") return descendants(this).filter(node => node.getAttribute("aria-label"));
      if (selector.includes("[role='combobox']") || selector.includes("button")) {
        return descendants(this).filter(node => node.getAttribute("role") === "combobox");
      }
      return [];
    }
  };
}

function descendants(root) {
  return root.children.flatMap(child => [child, ...descendants(child)]);
}

function attach(parent, child) {
  child.parentElement = parent;
  parent.children.push(child);
  return child;
}

function runCapture({ insideWatchlist = true } = {}) {
  const messages = [];
  const listeners = [];
  const body = makeNode({ tag: "BODY", width: 1200, height: 800 });
  const moduleRoot = attach(body, makeNode({ width: 700, height: 500 }));
  const header = attach(moduleRoot, makeNode({ tag: "HEADER", width: 700, height: 44 }));
  if (insideWatchlist) attach(header, makeNode({ tag: "BUTTON", ariaLabel: "Takip listesi seç", role: "combobox", width: 120, height: 32 }));
  const row = attach(moduleRoot, makeNode({ width: 700, height: 36 }));
  attach(row, makeNode({ text: "SYNTH", width: 150, height: 36 }));
  attach(row, makeNode({ text: "Synthetic Asset", width: 160, height: 36 }));
  attach(row, makeNode({ text: "", width: 130, height: 36 }));
  const priceCell = attach(row, makeNode({ width: 130, height: 36 }));
  const priceWrapper = attach(priceCell, makeNode({ width: 120, height: 36 }));
  const priceNode = attach(priceWrapper, makeNode({ tag: "SPAN", text: "$12,34", ariaLabel: "Son fiyat $12,34", width: 80, height: 24 }));
  attach(row, makeNode({ text: "", width: 120, height: 36 }));

  const document = {
    body,
    querySelectorAll(selector) {
      if (selector === "[aria-label]") return descendants(body).filter(node => node.getAttribute("aria-label"));
      return [];
    }
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(listener) { listeners.push(listener); } },
      sendMessage(message) { messages.push(message); return Promise.resolve(); }
    }
  };
  class MutationObserverMock {
    observe() {}
    disconnect() {}
  }
  const context = {
    document,
    chrome,
    location: { origin: "https://atlas.getmidas.com" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    MutationObserver: MutationObserverMock,
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {}
  };
  vm.runInNewContext(contentScript, context);
  listeners[0]({ type: "atlas:begin-capture" });
  return { messages, priceNode };
}

test("captures accessible Atlas quote rows only from the visible watchlist module", () => {
  const { messages } = runCapture();
  const rawSnapshot = messages.find(message => message.type === "atlas:visible-snapshot")?.payload;
  const snapshot = rawSnapshot ? JSON.parse(JSON.stringify(rawSnapshot)) : null;
  assert.equal(snapshot?.schema, "atlas.visible-quotes.v1");
  assert.deepEqual(snapshot?.headers, ["Sembol", "Son fiyat"]);
  assert.deepEqual(snapshot?.rows, [["SYNTH", "$12,34"]]);
});

test("does not interpret the same accessible row as watchlist data outside the watchlist module", () => {
  const { messages } = runCapture({ insideWatchlist: false });
  assert.equal(messages.some(message => message.type === "atlas:visible-snapshot"), false);
});
