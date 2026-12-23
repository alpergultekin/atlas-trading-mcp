import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import {
  classifyOrderPanelCandidate,
  isDomCalibrationValid,
  mapProbeToSelectors,
  normalizeOrderPanelSchema
} from "../packages/core/order-panel-schema.mjs";

const contentScript = await readFile(new URL("../apps/atlas-extension/content.js", import.meta.url), "utf8");

test("DOM probe classifies visible Atlas order-panel controls and maps selectors", () => {
  const candidates = [
    { tag: "span", text: "AAPL", selector: "[data-testid='symbol']" },
    { tag: "button", text: "Al", role: "tab", selector: "[data-testid='buy']" },
    { tag: "button", text: "Sat", role: "tab", selector: "[data-testid='sell']" },
    { tag: "button", text: "Piyasa", selector: "[data-gtm-handle='market']" },
    { tag: "button", text: "Limit", selector: "[data-gtm-handle='limit']" },
    { tag: "input", text: "", placeholder: "Tutar", ariaLabel: "Tutar", selector: "input[placeholder='Tutar']" },
    { tag: "span", text: "$190.25", selector: "[data-testid='price']" },
    { tag: "button", text: "Emri Gönder", selector: "[data-testid='submit']" },
    { tag: "button", text: "Onayla", selector: "[data-testid='confirm']" },
    { tag: "div", text: "Emir alındı", role: "status", selector: "[role='status']" }
  ].map(item => ({ ...item, kinds: classifyOrderPanelCandidate(item) }));

  assert.equal(candidates[0].kinds.includes("symbol"), true);
  assert.equal(candidates[1].kinds.includes("buy"), true);
  assert.equal(candidates[2].kinds.includes("sell"), true);
  assert.equal(candidates[5].kinds.includes("amount"), true);
  assert.equal(candidates[7].kinds.includes("submit"), true);

  const selectors = mapProbeToSelectors(candidates);
  assert.equal(selectors.symbolSelector, "[data-testid='symbol']");
  assert.equal(selectors.buyTabSelector, "[data-testid='buy']");
  assert.equal(selectors.sellTabSelector, "[data-testid='sell']");
  assert.equal(selectors.amountInputSelector, "input[placeholder='Tutar']");
  assert.equal(selectors.submitButtonSelector, "[data-testid='submit']");
  assert.equal(selectors.confirmButtonSelector, "[data-testid='confirm']");
  assert.equal(isDomCalibrationValid({ selectors }), true);

  const saved = normalizeOrderPanelSchema({
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt: "2026-12-23T12:00:00.000Z",
    candidates
  });
  assert.equal(saved.calibrated, true);
  assert.equal(saved.detectedCount >= 6, true);
  assert.throws(() => normalizeOrderPanelSchema({ pageOrigin: "https://evil.example", candidates }), /atlas\.getmidas\.com/);
});

test("content.js probe catalogs order-panel fields without clicking", () => {
  const clicks = [];
  const messages = [];
  const listeners = [];
  function node(fields) {
    return {
      tagName: fields.tag,
      innerText: fields.text || "",
      textContent: fields.text || "",
      children: [],
      parentElement: null,
      id: fields.id || "",
      disabled: false,
      value: fields.value || "",
      click() { clicks.push(fields.text || fields.tag); },
      getAttribute(name) {
        if (name === "aria-label") return fields.ariaLabel || null;
        if (name === "placeholder") return fields.placeholder || null;
        if (name === "data-testid") return fields.dataTestId || null;
        if (name === "data-gtm-handle") return fields.dataGtmHandle || null;
        if (name === "role") return fields.role || null;
        return null;
      },
      getBoundingClientRect() { return { width: 80, height: 32, top: 0, left: 0, right: 80, bottom: 32 }; }
    };
  }
  const nodes = [
    node({ tag: "SPAN", text: "NVDA", dataTestId: "order-symbol" }),
    node({ tag: "BUTTON", text: "Al", role: "tab", dataTestId: "buy-tab" }),
    node({ tag: "BUTTON", text: "Sat", role: "tab", dataTestId: "sell-tab" }),
    node({ tag: "INPUT", text: "", placeholder: "Tutar", dataTestId: "amount" }),
    node({ tag: "SPAN", text: "$120.50", dataTestId: "last-price" }),
    node({ tag: "BUTTON", text: "Emri Gönder", dataTestId: "submit-order" })
  ];
  const document = {
    hidden: false,
    body: { querySelectorAll() { return []; } },
    querySelectorAll() { return nodes; },
    querySelector() { return null; }
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(listener) { listeners.push(listener); } },
      sendMessage(message) { messages.push(message); return Promise.resolve(); }
    }
  };
  const context = {
    document,
    chrome,
    location: { origin: "https://atlas.getmidas.com" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    Node: { TEXT_NODE: 3 },
    HTMLInputElement: function HTMLInputElement() {},
    HTMLTextAreaElement: function HTMLTextAreaElement() {},
    Event: class { constructor(type) { this.type = type; } }
  };
  context.globalThis = context;
  vm.runInNewContext(contentScript, context);
  listeners[0]({ type: "atlas:probe-order-panel" });
  const report = messages.find(message => message.type === "atlas:order-panel-probe")?.payload;
  assert.equal(report?.schema, "atlas.order-panel-probe.v1");
  assert.equal(report.pageOrigin, "https://atlas.getmidas.com");
  assert.equal(report.candidates.some(item => item.dataTestId === "buy-tab" && item.kinds.includes("buy")), true);
  assert.equal(report.candidates.some(item => item.placeholder === "Tutar"), true);
  assert.equal(clicks.length, 0);
});
