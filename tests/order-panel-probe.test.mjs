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
    requestIdleCallback(callback) { callback({ didTimeout: false, timeRemaining: () => 50 }); return 1; },
    cancelIdleCallback() {},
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

test("order-panel schema detects decimal inputs, nearby Tutar labels, and form submit over chart-buy", () => {
  const amount = classifyOrderPanelCandidate({
    tag: "input",
    type: "text",
    inputMode: "decimal",
    nearbyText: "Tutar",
    inOrderPanel: true,
    selector: "input[inputmode='decimal']"
  });
  assert.equal(amount.includes("amount"), true);

  const unlabeled = classifyOrderPanelCandidate({
    tag: "input",
    type: "text",
    inputMode: "decimal",
    inOrderPanel: true,
    selector: "#qty"
  });
  assert.equal(unlabeled.includes("amount"), true);

  const chartBuy = classifyOrderPanelCandidate({
    tag: "button",
    text: "Al",
    dataGtmHandle: "chart-buy",
    selector: "[data-gtm-handle='chart-buy']"
  });
  assert.equal(chartBuy.includes("buy"), true);
  assert.equal(chartBuy.includes("submit"), false);

  const selectors = mapProbeToSelectors([
    { tag: "button", text: "Al", dataGtmHandle: "chart-buy", selector: "[data-gtm-handle='chart-buy']", kinds: classifyOrderPanelCandidate({ tag: "button", text: "Al", dataGtmHandle: "chart-buy" }) },
    { tag: "button", text: "Al", role: "tab", inOrderPanel: true, selector: "[data-testid='buy-tab']", kinds: ["buy", "submit"] },
    { tag: "input", type: "text", inputMode: "decimal", nearbyText: "Tutar", inOrderPanel: true, selector: "input[inputmode='decimal']", kinds: ["amount"] },
    { tag: "button", text: "Al", inOrderPanel: true, selector: "[data-testid='form-submit']", kinds: ["buy", "submit"] }
  ]);
  assert.equal(selectors.amountInputSelector, "input[inputmode='decimal']");
  assert.equal(selectors.submitButtonSelector, "[data-testid='form-submit']");
  assert.notEqual(selectors.submitButtonSelector, "[data-gtm-handle='chart-buy']");
});

function matchesProbeSelector(node, selector) {
  return String(selector || "").split(",").map(part => part.trim()).filter(Boolean).some(part => {
    if (part === "*") return true;
    if (part === "button") return node.tagName === "BUTTON";
    if (part === "input") return node.tagName === "INPUT";
    if (part === "textarea") return node.tagName === "TEXTAREA";
    if (part === "select") return node.tagName === "SELECT";
    if (part === "form") return node.tagName === "FORM";
    if (part === "label") return node.tagName === "LABEL";
    if (part === "h1" || part === "h2" || part === "h3") return node.tagName === part.toUpperCase();
    if (part === "span" || part === "div" || part === "p") return node.tagName === part.toUpperCase();
    if (part === "[role='tab']") return node.getAttribute("role") === "tab";
    if (part === "[role='button']") return node.getAttribute("role") === "button";
    if (part === "[role='textbox']") return node.getAttribute("role") === "textbox";
    if (part === "[role='spinbutton']") return node.getAttribute("role") === "spinbutton";
    if (part === "[role='status']") return node.getAttribute("role") === "status";
    if (part === "[role='alert']") return node.getAttribute("role") === "alert";
    if (part === "[role='dialog']") return node.getAttribute("role") === "dialog";
    if (part === "[role='heading']") return node.getAttribute("role") === "heading";
    if (part === "[data-testid]") return Boolean(node.getAttribute("data-testid"));
    if (part === "[data-gtm-handle]") return Boolean(node.getAttribute("data-gtm-handle"));
    if (part === "[data-chart-instrument-price]") return node.getAttribute("data-chart-instrument-price") != null;
    if (part === "[aria-modal='true']") return node.getAttribute("aria-modal") === "true";
    if (part === "[aria-label]") return Boolean(node.getAttribute("aria-label"));
    if (part.startsWith("label[for=")) return node.tagName === "LABEL";
    return false;
  });
}

function probeNode(fields) {
  const node = {
    tagName: fields.tag,
    innerText: fields.text || "",
    textContent: fields.text || "",
    children: fields.children || [],
    parentElement: null,
    id: fields.id || "",
    hidden: false,
    shadowRoot: fields.shadowRoot || null,
    inputMode: fields.inputMode || "",
    type: fields.type || "",
    name: fields.name || "",
    getAttribute(name) {
      if (name === "aria-label") return fields.ariaLabel || null;
      if (name === "placeholder") return fields.placeholder || null;
      if (name === "data-testid") return fields.dataTestId || null;
      if (name === "data-gtm-handle") return fields.dataGtmHandle || null;
      if (name === "data-chart-instrument-price") return fields.chartPrice ? "" : null;
      if (name === "role") return fields.role || null;
      if (name === "type") return fields.type || null;
      if (name === "inputmode") return fields.inputMode || null;
      if (name === "name") return fields.name || null;
      if (name === "aria-modal") return fields.ariaModal || null;
      if (name === "aria-hidden") return null;
      if (name === "aria-labelledby") return fields.labelledBy || null;
      return null;
    },
    querySelectorAll(selector) {
      const all = [];
      const walk = current => {
        for (const child of current.children || []) {
          all.push(child);
          walk(child);
        }
      };
      walk(node);
      return all.filter(child => matchesProbeSelector(child, selector));
    },
    contains(other) {
      if (other === node) return true;
      return node.querySelectorAll("*").includes(other);
    },
    closest(selector) {
      let current = node;
      while (current) {
        if (matchesProbeSelector(current, selector)) return current;
        current = current.parentElement;
      }
      return null;
    },
    getBoundingClientRect() { return { width: 80, height: 32, top: 0, left: 0, right: 80, bottom: 32 }; }
  };
  for (const child of node.children) child.parentElement = node;
  return node;
}

function runProbe(documentNodes, extra = {}) {
  const messages = [];
  const listeners = [];
  const queried = [];
  const document = {
    hidden: false,
    body: extra.body || { querySelectorAll() { return []; } },
    querySelectorAll(selector) {
      queried.push(selector);
      return documentNodes.filter(node => matchesProbeSelector(node, selector));
    },
    querySelector(selector) {
      return documentNodes.find(node => matchesProbeSelector(node, selector)) || extra.querySelector?.(selector) || null;
    },
    getElementById(id) {
      return documentNodes.find(node => node.id === id) || null;
    }
  };
  const chrome = {
    runtime: {
      onMessage: { addListener(listener) { listeners.push(listener); } },
      sendMessage(message) { messages.push(message); return Promise.resolve(); }
    }
  };
  const observeCalls = [];
  const context = {
    document,
    chrome,
    location: { origin: "https://atlas.getmidas.com" },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", position: "static" }),
    MutationObserver: class {
      observe(_target, options) { observeCalls.push(options); }
      disconnect() {}
    },
    requestIdleCallback(callback) { callback({ didTimeout: false, timeRemaining: () => 50 }); return 1; },
    cancelIdleCallback() {},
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
  return { listeners, messages, queried, observeCalls, context };
}

test("content.js probe finds Midas form inputs without scanning generic div/span noise", () => {
  const noise = Array.from({ length: 90 }, (_, index) => probeNode({ tag: index % 2 ? "DIV" : "SPAN", text: `noise-${index}` }));
  const label = probeNode({ tag: "LABEL", text: "Tutar" });
  const amount = probeNode({ tag: "INPUT", type: "text", inputMode: "decimal", name: "amount" });
  const buy = probeNode({ tag: "BUTTON", text: "Al", role: "tab" });
  const sell = probeNode({ tag: "BUTTON", text: "Sat", role: "tab" });
  const submit = probeNode({ tag: "BUTTON", text: "Al" });
  const chartBuy = probeNode({ tag: "BUTTON", text: "Al", dataGtmHandle: "chart-buy" });
  const form = probeNode({ tag: "FORM", children: [label, amount, buy, sell, submit] });
  const nodes = [...noise, chartBuy, form, label, amount, buy, sell, submit];
  const { listeners, messages, queried } = runProbe(nodes);
  listeners[0]({ type: "atlas:probe-order-panel" });
  const report = messages.find(message => message.type === "atlas:order-panel-probe")?.payload;
  assert.equal(queried.some(selector => /\bdiv\b|\bspan\b|\bp\b/.test(selector) && !selector.includes("data-testid")), false);
  assert.equal(report.candidates.some(item => String(item.text || "").startsWith("noise-")), false);
  assert.equal(report.candidates.some(item => item.inputMode === "decimal" && item.kinds.includes("amount")), true);
  assert.equal(report.candidates.some(item => item.dataGtmHandle === "chart-buy" && item.kinds.includes("submit")), false);
  const selectors = mapProbeToSelectors(report.candidates);
  assert.equal(Boolean(selectors.amountInputSelector), true);
  assert.notEqual(selectors.submitButtonSelector, "[data-gtm-handle='chart-buy']");
});

test("content.js probe reads open shadow roots and skips MutationObserver capture", () => {
  const shadowAmount = probeNode({ tag: "INPUT", type: "tel", inputMode: "numeric", ariaLabel: "Tutar" });
  const shadowRoot = {
    querySelectorAll(selector) {
      return matchesProbeSelector(shadowAmount, selector) ? [shadowAmount] : [];
    }
  };
  const host = probeNode({ tag: "FORM", shadowRoot });
  host.shadowRoot = shadowRoot;
  const { listeners, messages, observeCalls } = runProbe([host, probeNode({ tag: "BUTTON", text: "Sat", role: "tab" })]);
  listeners[0]({ type: "atlas:begin-capture" });
  listeners[0]({ type: "atlas:probe-order-panel" });
  const report = messages.find(message => message.type === "atlas:order-panel-probe")?.payload;
  assert.equal(report.candidates.some(item => item.kinds.includes("amount")), true);
  assert.equal(observeCalls.length, 0);
  assert.equal(contentScript.includes("MutationObserver"), false);
  assert.match(contentScript, /CAPTURE_MIN_GAP_MS = 8000/);
  assert.match(contentScript, /requestIdleCallback/);
  assert.match(contentScript, /document\.hidden/);
});
