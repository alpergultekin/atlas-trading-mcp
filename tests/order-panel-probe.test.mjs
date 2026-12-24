import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import {
  classifyOrderPanelCandidate,
  isDomCalibrationValid,
  isSpecificSelector,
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

function attrSelectorMatch(node, raw) {
  const selector = String(raw || "").trim();
  if (!selector) return false;
  if (selector === "*") return true;
  const has = selector.match(/:has\((.+)\)$/);
  const base = has ? selector.slice(0, has.index) : selector;
  const tagMatch = base.match(/^([a-z0-9-]+)/i);
  if (tagMatch && node.tagName !== tagMatch[1].toUpperCase()) return false;
  if (/^[a-z0-9-]+$/i.test(base) && !has) return node.tagName === base.toUpperCase();
  if (base.startsWith("#") && !base.includes("[")) return node.id === base.slice(1);
  const idEnds = base.match(/\[id\$=["']([^"']+)["']\]/);
  if (idEnds && !String(node.id || "").endsWith(idEnds[1])) return false;
  const attrs = [...base.matchAll(/\[([^=\]]+)(?:=["']([^"']*)["'])?\]/g)];
  for (const [, name, value] of attrs) {
    if (name === "id$") continue;
    const actual = name === "id" ? node.id : node.getAttribute(name);
    if (value == null) {
      if (actual == null) return false;
    } else if (String(actual || "") !== value) return false;
  }
  if (has) {
    const inner = has[1];
    if (inner.startsWith("+ ")) {
      const parent = node.parentElement;
      const kids = parent ? [...parent.children] : [];
      const next = kids[kids.indexOf(node) + 1];
      return Boolean(next && attrSelectorMatch(next, inner.slice(2)));
    }
    const descendants = node.querySelectorAll("*");
    return descendants.some(child => attrSelectorMatch(child, inner) || child.querySelectorAll("*").some(grand => attrSelectorMatch(grand, inner)));
  }
  return attrs.length > 0 || Boolean(idEnds) || base.startsWith("#") || Boolean(tagMatch);
}

function splitSelector(selector, delimiter) {
  const parts = [];
  let current = "";
  let depth = 0;
  for (const char of String(selector || "")) {
    if (char === "[" || char === "(") depth += 1;
    if (char === "]" || char === ")") depth = Math.max(0, depth - 1);
    if (char === delimiter && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function matchesComplexSelector(node, selector) {
  return splitSelector(selector, ",").some(part => {
    if (part.includes(" > ")) {
      const [parentSel, childSel] = part.split(" > ").map(item => item.trim());
      return attrSelectorMatch(node, childSel) && node.parentElement && matchesComplexSelector(node.parentElement, parentSel);
    }
    const bits = splitSelector(part, " ");
    if (bits.length > 1) {
      if (!attrSelectorMatch(node, bits[bits.length - 1]) && !matchesProbeSelector(node, bits[bits.length - 1])) return false;
      let current = node.parentElement;
      for (let index = bits.length - 2; index >= 0; index -= 1) {
        let found = false;
        while (current) {
          if (matchesComplexSelector(current, bits[index]) || matchesProbeSelector(current, bits[index]) || attrSelectorMatch(current, bits[index])) {
            found = true;
            current = current.parentElement;
            break;
          }
          current = current.parentElement;
        }
        if (!found) return false;
      }
      return true;
    }
    return matchesProbeSelector(node, part) || attrSelectorMatch(node, part);
  });
}

function midasNode(fields) {
  const node = {
    tagName: fields.tag,
    innerText: fields.text || "",
    textContent: fields.text || "",
    children: fields.children || [],
    parentElement: null,
    id: fields.id || "",
    hidden: false,
    disabled: false,
    value: fields.value || "",
    shadowRoot: null,
    inputMode: fields.inputMode || "",
    type: fields.type || "",
    name: fields.name || "",
    clicks: 0,
    click() {
      node.clicks += 1;
      fields.onClick?.(node);
    },
    dispatchEvent() { return true; },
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
      if (name === "aria-hidden") return null;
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
      return all.filter(child => matchesComplexSelector(child, selector));
    },
    querySelector(selector) {
      return node.querySelectorAll(selector)[0] || null;
    },
    contains(other) {
      if (other === node) return true;
      return node.querySelectorAll("*").includes(other);
    },
    closest(selector) {
      let current = node;
      while (current) {
        if (matchesComplexSelector(current, selector) || matchesProbeSelector(current, selector) || attrSelectorMatch(current, selector)) return current;
        current = current.parentElement;
      }
      return null;
    },
    getBoundingClientRect() { return { width: 80, height: 32, top: 0, left: 0, right: 80, bottom: 32 }; }
  };
  for (const [index, child] of node.children.entries()) {
    child.parentElement = node;
    child.previousElementSibling = node.children[index - 1] || null;
  }
  node.fields = fields;
  return node;
}

function flatten(node, list = []) {
  list.push(node);
  for (const child of node.children || []) flatten(child, list);
  return list;
}

function buildMidasOrderPanelDom() {
  const search = midasNode({ tag: "BUTTON", text: "Ara", dataGtmHandle: "global-search-open" });
  const symbol = midasNode({ tag: "SPAN", text: "AAPL" });
  const price = midasNode({ tag: "SPAN", text: "$190.25", chartPrice: true });
  const header = midasNode({ tag: "DIV", children: [symbol, price] });
  const buy = midasNode({
    tag: "BUTTON",
    text: "Al",
    role: "tab",
    id: "radix-_r_88_-trigger-buy",
    dataGtmHandle: "order-side-switch"
  });
  const sell = midasNode({
    tag: "BUTTON",
    text: "Sat",
    role: "tab",
    id: "radix-_r_88_-trigger-sell",
    dataGtmHandle: "order-side-switch"
  });
  const mode = midasNode({
    tag: "BUTTON",
    text: "Adet",
    ariaLabel: "Switch to Tutar",
    dataGtmHandle: "multi-mode-input-cycle",
    onClick(node) {
      node.fields.text = "Tutar";
      node.fields.ariaLabel = "Switch to Adet";
      node.textContent = "Tutar";
      node.innerText = "Tutar";
    }
  });
  const limitLabel = midasNode({ tag: "LABEL", text: "Limit fiyatı" });
  const limitInput = midasNode({
    tag: "INPUT",
    type: "text",
    inputMode: "numeric",
    value: "190.25"
  });
  const limitField = midasNode({ tag: "DIV", text: "Limit fiyatı", children: [limitLabel, limitInput] });
  const qtyLabel = midasNode({ tag: "LABEL", text: "Adet" });
  const qtyHint = midasNode({ tag: "SPAN", text: "1,614 adet alınabilir" });
  const amount = midasNode({
    tag: "INPUT",
    type: "text",
    inputMode: "numeric",
    placeholder: "0",
    value: ""
  });
  const qtyField = midasNode({ tag: "DIV", text: "Adet 1,614 adet alınabilir", children: [qtyLabel, qtyHint, amount] });
  const submit = midasNode({
    tag: "BUTTON",
    text: "Emir ver",
    type: "submit",
    dataGtmHandle: "order-submit"
  });
  const form = midasNode({ tag: "FORM", children: [mode, limitField, qtyField, submit] });
  const buyPanel = midasNode({ tag: "DIV", id: "radix-_r_88_-content-buy", children: [form] });
  const panel = midasNode({ tag: "DIV", children: [buy, sell, buyPanel] });
  const root = midasNode({ tag: "DIV", children: [search, header, panel] });
  return { root, nodes: flatten(root), search, symbol, price, buy, sell, mode, limitInput, amount, submit, form };
}

function runMidasContent(dom, { respond = false } = {}) {
  const messages = [];
  const listeners = [];
  const responses = [];
  const document = {
    hidden: false,
    body: dom.root,
    querySelectorAll(selector) {
      return flatten(dom.root).filter(node => matchesComplexSelector(node, selector) || matchesProbeSelector(node, selector));
    },
    querySelector(selector) {
      return document.querySelectorAll(selector)[0] || null;
    },
    getElementById(id) {
      return flatten(dom.root).find(node => node.id === id) || null;
    }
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
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1", position: "static" }),
    MutationObserver: class { observe() {} disconnect() {} },
    requestIdleCallback(callback) { callback({ didTimeout: false, timeRemaining: () => 50 }); return 1; },
    cancelIdleCallback() {},
    setTimeout,
    clearTimeout,
    setInterval: () => 1,
    clearInterval() {},
    Node: { TEXT_NODE: 3 },
    HTMLInputElement: function HTMLInputElement() {},
    HTMLTextAreaElement: function HTMLTextAreaElement() {},
    Event: class { constructor(type) { this.type = type; } }
  };
  context.globalThis = context;
  vm.runInNewContext(contentScript, context);
  const sendResponse = respond ? value => { responses.push(value); } : undefined;
  return { listeners, messages, responses, sendResponse, context };
}

test("probeOrderPanel maps the captured Midas Atlas DOM without radix IDs or the limit price input", () => {
  const dom = buildMidasOrderPanelDom();
  const { listeners, messages, responses, sendResponse } = runMidasContent(dom, { respond: true });
  listeners[0]({ type: "atlas:probe-order-panel" }, {}, sendResponse);
  assert.equal(messages.some(message => message.type === "atlas:order-panel-probe"), false);
  const report = responses[0]?.report;
  assert.equal(responses[0]?.ok, true);
  assert.equal(report.candidates.some(item => /#radix-|_r_88_/.test(item.selector || "")), false);
  const selectors = mapProbeToSelectors(report.candidates);
  assert.equal(selectors.buyTabSelector, `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`);
  assert.equal(selectors.sellTabSelector, `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`);
  assert.equal(selectors.amountInputSelector.includes("placeholder=\"0\"") || selectors.amountInputSelector.includes("placeholder='0'"), true);
  assert.equal(/limit|fiyat|price|stop/i.test(selectors.amountInputSelector), false);
  assert.notEqual(selectors.amountInputSelector, selectors.priceSelector);
  assert.equal(report.candidates.some(item => item.nearbyText && /limit fiyati/.test(item.nearbyText.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()) && item.selector === selectors.amountInputSelector), false);
  assert.equal(selectors.submitButtonSelector, `[data-gtm-handle="order-submit"]`);
  assert.equal(selectors.priceSelector, `[data-chart-instrument-price]`);
  assert.notEqual(selectors.symbolSelector, `[data-gtm-handle="global-search-open"]`);
  assert.equal(selectors.symbolSelector.includes("global-search-open"), false);
  assert.equal(Object.values(selectors).some(value => /#radix-/.test(value)), false);
  assert.equal(isSpecificSelector(selectors.symbolSelector), true);
  const saved = normalizeOrderPanelSchema({
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt: "2026-12-24T09:34:08.000Z",
    candidates: report.candidates,
    selectors
  });
  assert.equal(saved.calibrated, true);
  assert.equal(isDomCalibrationValid(saved), true);
});

test("executeBrowserOrder dry-run switches Adet to Tutar, fills $10, and never submits", async () => {
  const dom = buildMidasOrderPanelDom();
  const { listeners, messages } = runMidasContent(dom);
  const schema = {
    selectors: {
      symbolSelector: "span:has(+ [data-chart-instrument-price])",
      buyTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`,
      sellTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`,
      amountInputSelector: `[id$="-content-buy"] form input[placeholder="0"]`,
      priceSelector: `[data-chart-instrument-price]`,
      submitButtonSelector: `[data-gtm-handle="order-submit"]`,
      confirmButtonSelector: ""
    }
  };
  listeners[0]({
    type: "atlas:execute-order",
    order: {
      clientOrderId: "bo_dry_10",
      mode: "browser_dry_run",
      symbol: "AAPL",
      side: "buy",
      notionalUsd: 10,
      expectedPrice: 190.25,
      maxSlippagePercent: 0.5
    },
    schema
  });
  const started = Date.now();
  while (Date.now() - started < 1000 && !messages.some(message => message.type === "atlas:order-result")) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const result = messages.find(message => message.type === "atlas:order-result")?.result;
  assert.equal(result?.status, "dry_run_ok");
  assert.equal(result.clickedSubmit, false);
  assert.equal(dom.submit.clicks, 0);
  assert.equal(dom.mode.clicks, 1);
  assert.equal(dom.mode.fields.text, "Tutar");
  assert.equal(String(dom.amount.value), "10");
  assert.equal(result.trace.some(step => step.step === "amount-mode" && /Tutar/.test(step.detail)), true);
  assert.equal(result.trace.some(step => step.step === "amount" && step.ok), true);
  assert.equal(result.trace.some(step => step.step === "price" && step.ok), true);
  assert.equal(result.trace.some(step => step.step === "dry-run" && step.ok), true);
});
