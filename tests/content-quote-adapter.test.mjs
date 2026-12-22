import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const contentScript = await readFile(new URL("../apps/atlas-extension/content.js", import.meta.url), "utf8");

function makeNode({ tag = "DIV", text = "", ariaLabel = null, role = null, width = 500, height = 36, x = 0, y = 0 } = {}) {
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
    getBoundingClientRect() { return { x, y, left: x, right: x + width, top: y, bottom: y + height, width, height }; },
    querySelectorAll(selector) {
      const all = descendants(this);
      if (selector === "*") return all;
      return all.filter(node => {
        if (selector.includes("[aria-label]") && node.getAttribute("aria-label")) return true;
        if (selector.includes("div") && node.tagName === "DIV") return true;
        if (selector.includes("span") && node.tagName === "SPAN") return true;
        if (selector.includes("button") && node.tagName === "BUTTON") return true;
        if (selector.includes("[role='combobox']") && node.getAttribute("role") === "combobox") return true;
        if (selector.includes("[role='cell']") && node.getAttribute("role") === "cell") return true;
        if (selector.includes("[role='gridcell']") && node.getAttribute("role") === "gridcell") return true;
        if (selector.includes("[role='heading']") && node.getAttribute("role") === "heading") return true;
        return false;
      });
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

function runCapture({ insideWatchlist = true, insideAssetBoard = false, nestingDepth = 16 } = {}) {
  const messages = [];
  const listeners = [];
  const body = makeNode({ tag: "BODY", width: 1200, height: 800 });
  const moduleRoot = attach(body, makeNode({ width: 700, height: 500 }));
  const header = attach(moduleRoot, makeNode({ tag: "HEADER", width: 700, height: 44 }));
  attach(header, makeNode({ tag: "DIV", text: insideAssetBoard ? "Varlık (96)" : insideWatchlist ? "Takip Ettiklerim" : "Portföy" , width: 180, height: 32 }));
  if (insideAssetBoard) {
    for (const label of ["Fiyat", "% Günlük", "% Haftalık", "% Aylık", "Piyasa D."]) {
      attach(header, makeNode({ tag: "BUTTON", text: label, width: 90, height: 32 }));
    }
  }
  let rowsRoot = moduleRoot;
  for (let depth = 0; depth < nestingDepth; depth += 1) {
    rowsRoot = attach(rowsRoot, makeNode({ width: 700, height: 500 }));
  }

  const rowOffset = insideAssetBoard ? 50 : 0;
  for (const [symbol, price, y] of [["SYNTH", "$12,34", rowOffset], ["OTHER", "$56,78", rowOffset + 36]]) {
    const symbolRow = attach(rowsRoot, makeNode({ width: 100, height: 36, x: 0, y }));
    attach(symbolRow, makeNode({ tag: "P", text: symbol, width: 50, height: 16, x: 12, y: y + 10 }));
    const row = attach(rowsRoot, makeNode({ width: 700, height: 36, x: 120, y }));
    attach(row, makeNode({ text: "1,20%", width: 130, height: 36, x: 120, y }));
    attach(row, makeNode({ text: "2,30%", width: 130, height: 36, x: 250, y }));
    const priceCell = attach(row, makeNode({ width: 130, height: 36, x: 380, y }));
    const priceWrapper = attach(priceCell, makeNode({ width: 120, height: 36, x: 380, y }));
    attach(priceWrapper, makeNode({ tag: "SPAN", text: price, ariaLabel: `Son fiyat ${price}`, width: 80, height: 24, x: 390, y: y + 6 }));
    attach(row, makeNode({ text: "", width: 120, height: 36, x: 510, y }));
  }

  const document = {
    body,
    querySelectorAll(selector) {
      const all = descendants(body);
      if (selector === "*") return all;
      return all.filter(node => {
        if (selector.includes("[aria-label]") && node.getAttribute("aria-label")) return true;
        if (selector.includes("div") && node.tagName === "DIV") return true;
        if (selector.includes("span") && node.tagName === "SPAN") return true;
        if (selector.includes("button") && node.tagName === "BUTTON") return true;
        if (selector.includes("[role='cell']") && node.getAttribute("role") === "cell") return true;
        if (selector.includes("[role='gridcell']") && node.getAttribute("role") === "gridcell") return true;
        return false;
      });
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
  return { messages };
}

test("captures accessible Atlas quote rows only from the visible watchlist module", () => {
  const { messages } = runCapture();
  const rawSnapshot = messages.find(message => message.type === "atlas:visible-snapshot")?.payload;
  const snapshot = rawSnapshot ? JSON.parse(JSON.stringify(rawSnapshot)) : null;
  assert.equal(snapshot?.schema, "atlas.visible-quotes.v1");
  assert.deepEqual(snapshot?.headers, ["Sembol", "Son fiyat"]);
  assert.deepEqual(snapshot?.rows, [["SYNTH", "$12,34"], ["OTHER", "$56,78"]]);
});

test("does not interpret the same accessible row as watchlist data outside the watchlist module", () => {
  const { messages } = runCapture({ insideWatchlist: false });
  assert.equal(messages.some(message => message.type === "atlas:visible-snapshot"), false);
});

test("captures the visible Atlas asset board when it has price and change headers", () => {
  const { messages } = runCapture({ insideWatchlist: false, insideAssetBoard: true });
  const snapshot = messages.find(message => message.type === "atlas:visible-snapshot")?.payload;
  assert.equal(snapshot?.schema, "atlas.visible-quotes.v1");
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot?.headers)), ["Sembol", "Son fiyat", "Günlük %", "Haftalık %", "Aylık %"]);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot?.rows)), [["SYNTH", "$12,34", "1,20%", "2,30%", ""], ["OTHER", "$56,78", "1,20%", "2,30%", ""]]);
});
