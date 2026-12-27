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
  const not = selector.match(/:not\((.+)\)$/);
  const withoutPseudo = has ? selector.slice(0, has.index) : not ? selector.slice(0, not.index) : selector;
  const base = withoutPseudo;
  const nth = base.match(/:nth-of-type\((\d+)\)/);
  const withoutNth = nth ? base.replace(/:nth-of-type\(\d+\)/, "") : base;
  const tagMatch = withoutNth.match(/^([a-z0-9-]+)/i);
  if (tagMatch && node.tagName !== tagMatch[1].toUpperCase()) return false;
  if (nth) {
    const siblings = [...(node.parentElement?.children || [])].filter(child => child.tagName === node.tagName);
    if (siblings.indexOf(node) + 1 !== Number(nth[1])) return false;
  }
  if (/^[a-z0-9-]+$/i.test(withoutNth) && !has && !not) return node.tagName === withoutNth.toUpperCase();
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
  if (not && attrSelectorMatch(node, not[1])) return false;
  if (has) {
    const inner = has[1];
    if (inner.startsWith("+ ")) {
      const parent = node.parentElement;
      const kids = parent ? [...parent.children] : [];
      const next = kids[kids.indexOf(node) + 1];
      return Boolean(next && attrSelectorMatch(next, inner.slice(2)));
    }
    const descendants = Array.from(node.querySelectorAll("*"));
    return descendants.some(child => attrSelectorMatch(child, inner) || Array.from(child.querySelectorAll("*")).some(grand => attrSelectorMatch(grand, inner)));
  }
  return attrs.length > 0 || Boolean(idEnds) || base.startsWith("#") || Boolean(tagMatch) || Boolean(not);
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
      const chain = splitSelector(part, ">").map(item => item.trim()).filter(Boolean);
      if (!attrSelectorMatch(node, chain[chain.length - 1]) && !matchesProbeSelector(node, chain[chain.length - 1])) return false;
      let current = node.parentElement;
      for (let index = chain.length - 2; index >= 0; index -= 1) {
        if (!current) return false;
        if (!matchesComplexSelector(current, chain[index]) && !matchesProbeSelector(current, chain[index]) && !attrSelectorMatch(current, chain[index])) return false;
        current = current.parentElement;
      }
      return true;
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
    children: fields.children || [],
    parentElement: null,
    id: fields.id || "",
    hidden: fields.hidden === true,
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
    get innerText() {
      return node.textContent;
    },
    set innerText(value) {
      fields.text = value;
    },
    get textContent() {
      if (fields.text) return fields.text;
      return (node.children || []).map(child => child.textContent || "").filter(Boolean).join(" ");
    },
    set textContent(value) {
      fields.text = value;
    },
    getAttribute(name) {
      if (name === "aria-label") return fields.ariaLabel || null;
      if (name === "placeholder") return fields.placeholder || null;
      if (name === "data-testid") return fields.dataTestId || null;
      if (name === "data-gtm-handle") return fields.dataGtmHandle || null;
      if (name === "data-gtm-dashboard-id") return fields.dashboardId || null;
      if (name === "data-gtm-active") return fields.dashboardActive || null;
      if (name === "data-chart-instrument-price") return fields.chartPrice ? "" : null;
      if (name === "data-state") return fields.dataState || null;
      if (name === "data-chart-instrument-trigger") return fields.chartTrigger ? "true" : null;
      if (name === "data-slot") return fields.dataSlot || null;
      if (name === "data-gtm-asset-vertical") return fields.vertical || null;
      if (name === "data-gtm-order-side") return fields.orderSide || null;
      if (name === "data-gtm-order-type") return fields.orderType || null;
      if (name === "data-gtm-mode-key") return fields.modeKey || null;
      if (name === "data-gtm-instrument-id") return fields.instrumentId || null;
      if (name === "role") return fields.role || null;
      if (name === "type") return fields.type || null;
      if (name === "inputmode") return fields.inputMode || null;
      if (name === "name") return fields.name || null;
      if (name === "aria-hidden") return node.hidden ? "true" : null;
      if (name === "aria-modal") return fields.ariaModal || null;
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
      return Array.from(node.querySelectorAll("*")).includes(other);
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
  const buyPanel = midasNode({ tag: "DIV", id: "radix-_r_88_-content-buy", role: "tabpanel", dataState: "active", children: [form] });
  const panel = midasNode({ tag: "DIV", children: [buy, sell, buyPanel] });
  const root = midasNode({ tag: "DIV", children: [search, header, panel] });
  return { root, nodes: flatten(root), search, symbol, price, buy, sell, mode, limitInput, amount, submit, form };
}

function asNodeList(nodes) {
  const items = Array.from(nodes || []);
  const list = {
    length: items.length,
    item(index) {
      return items[index] ?? null;
    },
    forEach(callback, thisArg) {
      items.forEach(callback, thisArg);
    },
    [Symbol.iterator]() {
      return items[Symbol.iterator]();
    }
  };
  for (let index = 0; index < items.length; index += 1) list[index] = items[index];
  return list;
}

function wrapQuerySelectorAllAsNodeList(target) {
  if (!target?.querySelectorAll) return;
  const original = target.querySelectorAll.bind(target);
  target.querySelectorAll = selector => asNodeList(original(selector));
}

function runMidasContent(dom, { respond = false, nodeList = false } = {}) {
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
      return Array.from(document.querySelectorAll(selector))[0] || null;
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
    getComputedStyle: element => {
      let current = element;
      while (current) {
        if (current.hidden) return { display: "none", visibility: "hidden", opacity: "0", position: "static" };
        current = current.parentElement;
      }
      return { display: "block", visibility: "visible", opacity: "1", position: "static" };
    },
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
  context.FocusEvent = context.Event;
  context.KeyboardEvent = class { constructor(type, init) { this.type = type; this.key = init?.key; } };
  document.dispatchEvent = () => true;
  context.globalThis = context;
  if (nodeList) {
    wrapQuerySelectorAllAsNodeList(document);
    wrapQuerySelectorAllAsNodeList(document.body);
    for (const node of flatten(dom.root)) wrapQuerySelectorAllAsNodeList(node);
  }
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

function modeToggle() {
  return midasNode({
    tag: "BUTTON",
    text: "Adet",
    ariaLabel: "Switch to Tutar",
    dataGtmHandle: "multi-mode-input-cycle",
    onClick(node) {
      node.fields.text = "Tutar";
      node.fields.ariaLabel = "Switch to Adet";
    }
  });
}

function buildPortfolioOrderForm(side) {
  const mode = modeToggle();
  const limitLabel = midasNode({ tag: "LABEL", text: "Limit fiyatı" });
  const limitInput = midasNode({
    tag: "INPUT",
    type: "text",
    inputMode: "numeric",
    value: "742.50"
  });
  const limitField = midasNode({ tag: "DIV", text: "Limit fiyatı", children: [limitLabel, limitInput] });
  const qtyLabel = midasNode({ tag: "LABEL", text: "Adet" });
  const amount = midasNode({
    tag: "INPUT",
    type: "text",
    inputMode: "numeric",
    placeholder: "0",
    value: ""
  });
  const qtyField = midasNode({ tag: "DIV", text: "Adet", children: [qtyLabel, amount] });
  const submit = midasNode({
    tag: "BUTTON",
    text: "Emir ver",
    type: "submit",
    dataGtmHandle: "order-submit"
  });
  const form = midasNode({ tag: "FORM", children: [mode, limitField, qtyField, submit] });
  const panel = midasNode({
    tag: "DIV",
    id: `radix-_r_91_-content-${side}`,
    role: "tabpanel",
    dataState: side === "buy" ? "active" : "inactive",
    hidden: side !== "buy",
    children: [form]
  });
  return { mode, limitInput, amount, submit, form, panel };
}

function buildPortfolioOrderPanelDom() {
  const gizle = midasNode({ tag: "BUTTON", text: "Gizle", dataGtmHandle: "feedback-dismiss" });
  const search = midasNode({ tag: "BUTTON", text: "Arama", dataGtmHandle: "global-search-open" });
  const portfolio = midasNode({
    tag: "DIV",
    text: "22$13.624,08$37,77(%0,28) Günlük getiri",
    dataTestId: "portfolio-total"
  });
  const symbol = midasNode({ tag: "SPAN", text: "KLAC" });
  const header = midasNode({ tag: "DIV", children: [symbol] });
  const buyForm = buildPortfolioOrderForm("buy");
  const sellForm = buildPortfolioOrderForm("sell");
  const buy = midasNode({
    tag: "BUTTON",
    text: "Al",
    role: "tab",
    id: "radix-_r_91_-trigger-buy",
    dataGtmHandle: "order-side-switch",
    onClick() {
      buyForm.panel.fields.dataState = "active";
      buyForm.panel.hidden = false;
      sellForm.panel.fields.dataState = "inactive";
      sellForm.panel.hidden = true;
    }
  });
  const sell = midasNode({
    tag: "BUTTON",
    text: "Sat",
    role: "tab",
    id: "radix-_r_91_-trigger-sell",
    dataGtmHandle: "order-side-switch",
    onClick() {
      sellForm.panel.fields.dataState = "active";
      sellForm.panel.hidden = false;
      buyForm.panel.fields.dataState = "inactive";
      buyForm.panel.hidden = true;
    }
  });
  const panel = midasNode({
    tag: "DIV",
    role: "dialog",
    ariaModal: "true",
    children: [header, buy, sell, buyForm.panel, sellForm.panel]
  });
  const root = midasNode({ tag: "DIV", children: [gizle, search, portfolio, panel] });
  return {
    root,
    gizle,
    search,
    portfolio,
    symbol,
    buy,
    sell,
    buyAmount: buyForm.amount,
    sellAmount: sellForm.amount,
    buyMode: buyForm.mode,
    sellMode: sellForm.mode,
    buySubmit: buyForm.submit,
    sellSubmit: sellForm.submit,
    buyLimit: buyForm.limitInput,
    sellLimit: sellForm.limitInput
  };
}

async function waitForOrderResult(messages, timeoutMs = 1500) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs && !messages.some(message => message.type === "atlas:order-result")) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  return messages.find(message => message.type === "atlas:order-result")?.result;
}

test("Turkish UI labels, feedback-dismiss, and portfolio totals are never symbol or price selectors", () => {
  for (const text of ["Gizle", "Arama", "Varlık", "Fiyat", "Pozisyon", "Adet", "Tutar", "Al", "Sat", "Tam ekran"]) {
    const kinds = classifyOrderPanelCandidate({
      tag: "button",
      text,
      dataGtmHandle: text === "Gizle" ? "feedback-dismiss" : text === "Arama" ? "global-search-open" : undefined,
      selector: `[data-testid='label-${text}']`
    });
    assert.equal(kinds.includes("symbol"), false, text);
  }
  const mapped = mapProbeToSelectors([
    { tag: "button", text: "Gizle", dataGtmHandle: "feedback-dismiss", selector: `[data-gtm-handle="feedback-dismiss"]`, kinds: ["symbol"] },
    { tag: "div", text: "22$13.624,08$37,77(%0,28)", dataTestId: "portfolio-total", selector: "[data-testid='portfolio-total']", kinds: ["price"] },
    { tag: "span", text: "KLAC", inOrderPanel: true, selector: "[data-testid='order-symbol']", kinds: classifyOrderPanelCandidate({ tag: "span", text: "KLAC", inOrderPanel: true, selector: "[data-testid='order-symbol']" }) },
    { tag: "button", text: "Al", role: "tab", inOrderPanel: true, selector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`, kinds: ["buy"] },
    { tag: "button", text: "Sat", role: "tab", inOrderPanel: true, selector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`, kinds: ["sell"] },
    { tag: "input", placeholder: "0", nearbyText: "Adet", inOrderPanel: true, selector: `[data-state="active"] form input[placeholder="0"]`, kinds: ["amount"] },
    { tag: "input", type: "text", inputMode: "numeric", nearbyText: "Limit fiyatı", inOrderPanel: true, selector: `form input[inputmode="numeric"]:not([placeholder="0"])`, kinds: ["price"] },
    { tag: "button", text: "Emir ver", inOrderPanel: true, selector: `[data-gtm-handle="order-submit"]`, kinds: ["submit"] }
  ]);
  assert.equal(mapped.symbolSelector, "[data-testid='order-symbol']");
  assert.notEqual(mapped.symbolSelector, `[data-gtm-handle="feedback-dismiss"]`);
  assert.notEqual(mapped.priceSelector, "[data-testid='portfolio-total']");
  assert.equal(mapped.priceSelector.includes("portfolio-total"), false);
  assert.equal(isSpecificSelector(mapped.symbolSelector), true);
});

test("probeOrderPanel calibrates the Portfolio screen without a chart, Gizle, or portfolio total", () => {
  const dom = buildPortfolioOrderPanelDom();
  const { listeners, responses, sendResponse } = runMidasContent(dom, { respond: true });
  listeners[0]({ type: "atlas:probe-order-panel" }, {}, sendResponse);
  const report = responses[0]?.report;
  assert.equal(responses[0]?.ok, true);
  const selectors = mapProbeToSelectors(report.candidates);
  assert.notEqual(selectors.symbolSelector, `[data-gtm-handle="feedback-dismiss"]`);
  assert.equal(String(selectors.symbolSelector).includes("feedback-dismiss"), false);
  assert.equal(String(selectors.symbolSelector).includes("Gizle"), false);
  assert.equal(report.candidates.some(item => item.text === "Gizle" && (item.kinds || []).includes("symbol")), false);
  assert.equal(report.candidates.some(item => item.text === "KLAC" && (item.kinds || []).includes("symbol")), true);
  assert.notEqual(selectors.priceSelector, "[data-testid='portfolio-total']");
  assert.equal(String(selectors.priceSelector).includes("portfolio-total"), false);
  assert.equal(/22\$13\.624/.test(selectors.priceSelector), false);
  assert.equal(
    /data-state=["']active["']/.test(selectors.amountInputSelector)
      || /order-submit/.test(selectors.amountInputSelector)
      || (selectors.amountInputSelector.includes("placeholder") && !/-content-buy|-content-sell/.test(selectors.amountInputSelector)),
    true
  );
  assert.equal(/-content-buy/.test(selectors.amountInputSelector), false);
  const saved = normalizeOrderPanelSchema({
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt: "2026-12-24T09:48:46.000Z",
    candidates: report.candidates,
    selectors
  });
  assert.equal(saved.calibrated, true);
  assert.equal(isDomCalibrationValid(saved), true);
});

test("executeBrowserOrder dry-run succeeds for buy and sell on the Portfolio screen", async () => {
  for (const side of ["buy", "sell"]) {
    const dom = buildPortfolioOrderPanelDom();
    const { listeners, messages, responses, sendResponse } = runMidasContent(dom, { respond: true });
    listeners[0]({ type: "atlas:probe-order-panel" }, {}, sendResponse);
    const selectors = mapProbeToSelectors(responses[0].report.candidates);
    listeners[0]({
      type: "atlas:execute-order",
      order: {
        clientOrderId: `bo_portfolio_${side}`,
        mode: "browser_dry_run",
        symbol: "KLAC",
        side,
        notionalUsd: 10,
        expectedPrice: 742.50,
        maxSlippagePercent: 0.5
      },
      schema: { selectors: { ...selectors, confirmButtonSelector: "" } }
    });
    const result = await waitForOrderResult(messages);
    assert.equal(result?.status, "dry_run_ok", `${side}: ${result?.reason || "no result"}`);
    assert.equal(result.clickedSubmit, false);
    assert.equal(dom.buySubmit.clicks, 0);
    assert.equal(dom.sellSubmit.clicks, 0);
    const amount = side === "sell" ? dom.sellAmount : dom.buyAmount;
    const mode = side === "sell" ? dom.sellMode : dom.buyMode;
    assert.equal(String(amount.value), "10");
    assert.equal(mode.fields.text, "Tutar");
    assert.equal(result.trace.some(step => step.step === "symbol" && step.ok), true);
    assert.equal(result.trace.some(step => step.step === "amount-mode" && /Tutar/.test(step.detail)), true);
    assert.equal(result.trace.some(step => step.step === "amount" && step.ok), true);
    assert.equal(result.trace.some(step => step.step === "price" && step.ok), true);
    assert.equal(result.trace.some(step => step.step === "submit" && step.ok), true);
    assert.equal(result.trace.some(step => step.step === "dry-run" && step.ok), true);
  }
});

const LIVE_ZERO_FOOTER_SELECTOR = `form:nth-of-type(1) > div:nth-of-type(2) > div:nth-of-type(1) > div:nth-of-type(1) > span:nth-of-type(1)`;

function buildLiveSoxlChartOrderPanelDom({ includeChartPrice = true, switchPlaceholder = false } = {}) {
  const search = midasNode({ tag: "BUTTON", text: "Ara", dataGtmHandle: "global-search-open" });
  const symbol = midasNode({ tag: "SPAN", text: "SOXL" });
  const price = includeChartPrice ? midasNode({ tag: "SPAN", text: "$32,45", chartPrice: true }) : null;
  const header = midasNode({ tag: "DIV", children: price ? [symbol, price] : [symbol] });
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
  const amount = midasNode({
    tag: "INPUT",
    type: "text",
    inputMode: "numeric",
    placeholder: "0",
    value: ""
  });
  const qtyLabel = midasNode({ tag: "LABEL", text: "Adet" });
  const qtyHint = midasNode({ tag: "SPAN", text: "12 adet alınabilir" });
  const qtyField = midasNode({ tag: "DIV", text: "Adet 12 adet alınabilir", children: [qtyLabel, qtyHint, amount] });
  const mode = midasNode({
    tag: "BUTTON",
    text: "Adet",
    ariaLabel: "Switch to Tutar",
    dataGtmHandle: "multi-mode-input-cycle",
    onClick(node) {
      node.fields.text = "Tutar";
      node.fields.ariaLabel = "Switch to Adet";
      qtyLabel.fields.text = "Tutar";
      qtyField.fields.text = "Tutar";
      if (switchPlaceholder) amount.fields.placeholder = "0,00";
    }
  });
  const limitLabel = midasNode({ tag: "LABEL", text: "Limit fiyatı" });
  const limitInput = midasNode({
    tag: "INPUT",
    type: "text",
    inputMode: "numeric",
    value: "32,45"
  });
  const limitField = midasNode({ tag: "DIV", text: "Limit fiyatı", children: [limitLabel, limitInput] });
  const submit = midasNode({
    tag: "BUTTON",
    text: "Emir ver",
    type: "submit",
    dataGtmHandle: "order-submit"
  });
  const fields = midasNode({ tag: "DIV", children: [mode, limitField, qtyField, submit] });
  const zeroTotal = midasNode({ tag: "SPAN", text: "$0,00" });
  const fee = midasNode({ tag: "SPAN", text: "$1,50" });
  const footerInner = midasNode({ tag: "DIV", children: [zeroTotal, fee] });
  const footerWrap = midasNode({ tag: "DIV", children: [footerInner] });
  const footer = midasNode({ tag: "DIV", children: [footerWrap] });
  const form = midasNode({ tag: "FORM", children: [fields, footer] });
  const buyPanel = midasNode({ tag: "DIV", id: "radix-_r_88_-content-buy", role: "tabpanel", dataState: "active", children: [form] });
  const panelSymbol = includeChartPrice ? null : midasNode({ tag: "SPAN", text: "SOXL" });
  const panel = midasNode({ tag: "DIV", children: panelSymbol ? [panelSymbol, buy, sell, buyPanel] : [buy, sell, buyPanel] });
  const root = midasNode({ tag: "DIV", children: [search, header, panel] });
  return { root, symbol, panelSymbol, price, buy, sell, mode, limitInput, amount, submit, form, zeroTotal, fee };
}

test("probeOrderPanel captures chart price and ignores $0,00 / $1,50 footer summary spans", () => {
  const dom = buildLiveSoxlChartOrderPanelDom();
  const { listeners, responses, sendResponse } = runMidasContent(dom, { respond: true });
  listeners[0]({ type: "atlas:probe-order-panel" }, {}, sendResponse);
  const report = responses[0]?.report;
  assert.equal(responses[0]?.ok, true);
  assert.equal(report.candidates.some(item => item.selector === "[data-chart-instrument-price]" && (item.kinds || []).includes("price")), true);
  const selectors = mapProbeToSelectors(report.candidates);
  assert.equal(selectors.symbolSelector, "span:has(+ [data-chart-instrument-price])");
  assert.equal(selectors.buyTabSelector, `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`);
  assert.equal(selectors.sellTabSelector, `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`);
  assert.equal(selectors.amountInputSelector, `[data-state="active"] form input[placeholder="0"]`);
  assert.equal(selectors.submitButtonSelector, `[data-gtm-handle="order-submit"]`);
  assert.equal(selectors.priceSelector, `[data-chart-instrument-price]`);
  assert.notEqual(selectors.priceSelector, LIVE_ZERO_FOOTER_SELECTOR);
  const mapped = mapProbeToSelectors([
    { tag: "span", text: "$0,00", inOrderPanel: true, selector: LIVE_ZERO_FOOTER_SELECTOR, kinds: ["price"] },
    { tag: "span", text: "$1,50", inOrderPanel: true, nearbyText: "Komisyon", selector: "form span.fee", kinds: ["price"] },
    { tag: "span", text: "$32,45", selector: "[data-chart-instrument-price]", kinds: ["price"] },
    { tag: "input", type: "text", inputMode: "numeric", nearbyText: "Limit fiyatı", inOrderPanel: true, selector: `form input[inputmode="numeric"]:not([placeholder="0"])`, kinds: ["price"] }
  ]);
  assert.equal(mapped.priceSelector, "[data-chart-instrument-price]");
  const withoutChart = mapProbeToSelectors([
    { tag: "span", text: "$0,00", inOrderPanel: true, selector: LIVE_ZERO_FOOTER_SELECTOR, kinds: ["price"] },
    { tag: "span", text: "$1,50", inOrderPanel: true, nearbyText: "Komisyon", selector: "form span.fee", kinds: ["price"] },
    { tag: "input", type: "text", inputMode: "numeric", nearbyText: "Limit fiyatı", inOrderPanel: true, selector: `form input[inputmode="numeric"]:not([placeholder="0"])`, kinds: ["price"] }
  ]);
  assert.equal(withoutChart.priceSelector, `form input[inputmode="numeric"]:not([placeholder="0"])`);
});

test("resolvePriceNode skips a visible $0,00 footer selector and falls back to chart price or Limit fiyatı", async () => {
  for (const includeChartPrice of [true, false]) {
    const dom = buildLiveSoxlChartOrderPanelDom({ includeChartPrice });
    const { listeners, messages } = runMidasContent(dom);
    listeners[0]({
      type: "atlas:execute-order",
      order: {
        clientOrderId: `bo_zero_footer_${includeChartPrice ? "chart" : "limit"}`,
        mode: "browser_dry_run",
        symbol: "SOXL",
        side: "buy",
        notionalUsd: 5,
        expectedPrice: 32.45,
        maxSlippagePercent: 0.5
      },
      schema: {
        selectors: {
          symbolSelector: includeChartPrice ? "span:has(+ [data-chart-instrument-price])" : "[data-testid='missing-symbol']",
          buyTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`,
          sellTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`,
          amountInputSelector: `[data-state="active"] form input[placeholder="0"]`,
          priceSelector: LIVE_ZERO_FOOTER_SELECTOR,
          submitButtonSelector: `[data-gtm-handle="order-submit"]`,
          confirmButtonSelector: ""
        }
      }
    });
    const result = await waitForOrderResult(messages);
    assert.equal(result?.status, "dry_run_ok", `${includeChartPrice ? "chart" : "limit"}: ${result?.reason || "no result"} · ${JSON.stringify(result?.trace || [])}`);
    assert.equal(result.clickedSubmit, false);
    assert.equal(dom.submit.clicks, 0);
    assert.equal(String(dom.amount.value), "5");
    assert.equal(result.trace.some(step => step.step === "price" && step.ok), true);
  }
});

test("browser_dry_run finds the Tutar input after Adet placeholder changes from 0 to 0,00", async () => {
  const dom = buildLiveSoxlChartOrderPanelDom({ switchPlaceholder: true });
  const { listeners, messages, responses, sendResponse } = runMidasContent(dom, { respond: true });
  listeners[0]({ type: "atlas:probe-order-panel" }, {}, sendResponse);
  const selectors = mapProbeToSelectors(responses[0].report.candidates);
  assert.equal(selectors.amountInputSelector.includes("placeholder=\"0\"") || selectors.amountInputSelector.includes("placeholder='0'"), true);
  listeners[0]({
    type: "atlas:execute-order",
    order: {
      clientOrderId: "bo_tutar_placeholder",
      mode: "browser_dry_run",
      symbol: "SOXL",
      side: "buy",
      notionalUsd: 5,
      expectedPrice: 32.45,
      maxSlippagePercent: 0.5
    },
    schema: { selectors: { ...selectors, confirmButtonSelector: "" } }
  });
  const result = await waitForOrderResult(messages);
  assert.equal(dom.amount.fields.placeholder, "0,00");
  assert.equal(result?.status, "dry_run_ok", `${result?.reason || "no result"} · ${JSON.stringify(result?.trace || [])}`);
  assert.equal(result.clickedSubmit, false);
  assert.equal(dom.submit.clicks, 0);
  assert.equal(dom.mode.fields.text, "Tutar");
  assert.equal(String(dom.amount.value), "5");
  assert.equal(result.trace.some(step => step.step === "amount-mode" && /Tutar/.test(step.detail)), true);
  assert.equal(result.trace.some(step => step.step === "amount" && step.ok), true);
  assert.equal(result.trace.some(step => step.step === "price" && step.ok), true);
  assert.equal(result.trace.some(step => step.step === "dry-run" && step.ok), true);
});

test("browser_dry_run succeeds when querySelectorAll returns a NodeList without Array methods", async () => {
  const sample = asNodeList([{ id: "n1" }]);
  assert.equal(typeof sample.find, "undefined");
  assert.equal(typeof sample.filter, "undefined");
  assert.equal(typeof sample.map, "undefined");
  assert.equal(sample.length, 1);
  const dom = buildLiveSoxlChartOrderPanelDom({ switchPlaceholder: true });
  const { listeners, messages, responses, sendResponse } = runMidasContent(dom, { respond: true, nodeList: true });
  listeners[0]({ type: "atlas:probe-order-panel" }, {}, sendResponse);
  assert.equal(responses[0]?.ok, true);
  const report = responses[0].report;
  assert.equal(report.candidates.some(item => item.selector === "[data-chart-instrument-price]" && (item.kinds || []).includes("price")), true);
  const selectors = mapProbeToSelectors(report.candidates);
  assert.equal(selectors.priceSelector, "[data-chart-instrument-price]");
  assert.notEqual(selectors.priceSelector, "span:has(+ [data-chart-instrument-price])");
  listeners[0]({
    type: "atlas:execute-order",
    order: {
      clientOrderId: "bo_nodelist_dry_run",
      mode: "browser_dry_run",
      symbol: "SOXL",
      side: "buy",
      notionalUsd: 5,
      expectedPrice: 32.45,
      maxSlippagePercent: 0.5
    },
    schema: { selectors: { ...selectors, confirmButtonSelector: "" } }
  });
  const result = await waitForOrderResult(messages);
  assert.equal(result?.status, "dry_run_ok", `${result?.reason || "no result"} · ${JSON.stringify(result?.trace || [])}`);
  assert.equal(/find is not a function|filter is not a function|map is not a function/.test(String(result?.reason || "")), false);
  assert.equal(result.clickedSubmit, false);
  assert.equal(dom.submit.clicks, 0);
  assert.equal(dom.mode.fields.text, "Tutar");
  assert.equal(String(dom.amount.value), "5");
  assert.equal(result.trace.some(step => step.step === "amount-mode" && /Tutar/.test(step.detail)), true);
  assert.equal(result.trace.some(step => step.step === "amount" && step.ok), true);
  assert.equal(result.trace.some(step => step.step === "price" && step.ok), true);
  assert.equal(result.trace.some(step => step.step === "dry-run" && step.ok), true);
});

test("span:has(+ [data-chart-instrument-price]) is never selected as priceSelector", () => {
  const soxlSymbol = {
    tag: "span",
    text: "SOXL",
    selector: "span:has(+ [data-chart-instrument-price])",
    kinds: ["symbol", "price"]
  };
  const chartPrice = {
    tag: "span",
    text: "$32,45",
    selector: "[data-chart-instrument-price]",
    kinds: ["price"]
  };
  const mapped = mapProbeToSelectors([
    soxlSymbol,
    chartPrice,
    { tag: "button", text: "Al", role: "tab", inOrderPanel: true, selector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`, kinds: ["buy"] },
    { tag: "button", text: "Sat", role: "tab", inOrderPanel: true, selector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`, kinds: ["sell"] },
    { tag: "input", placeholder: "0", nearbyText: "Adet", inOrderPanel: true, selector: `[data-state="active"] form input[placeholder="0"]`, kinds: ["amount"] },
    { tag: "button", text: "Emir ver", inOrderPanel: true, selector: `[data-gtm-handle="order-submit"]`, kinds: ["submit"] }
  ]);
  assert.equal(mapped.priceSelector, "[data-chart-instrument-price]");
  assert.notEqual(mapped.priceSelector, soxlSymbol.selector);
  assert.equal(String(mapped.priceSelector).includes(":has("), false);
  const withoutChart = mapProbeToSelectors([
    soxlSymbol,
    { tag: "input", type: "text", inputMode: "numeric", nearbyText: "Limit fiyatı", inOrderPanel: true, selector: `form input[inputmode="numeric"]:not([placeholder="0"])`, kinds: ["price"] }
  ]);
  assert.notEqual(withoutChart.priceSelector, soxlSymbol.selector);
  assert.equal(String(withoutChart.priceSelector).includes(":has("), false);
  const kinds = classifyOrderPanelCandidate({
    tag: "span",
    text: "SOXL",
    selector: "span:has(+ [data-chart-instrument-price])"
  });
  assert.equal(kinds.includes("symbol"), true);
  assert.equal(kinds.includes("price"), false);

  const dom = buildLiveSoxlChartOrderPanelDom();
  const { listeners, responses, sendResponse } = runMidasContent(dom, { respond: true });
  listeners[0]({ type: "atlas:probe-order-panel" }, {}, sendResponse);
  const report = responses[0]?.report;
  const symbolCandidate = report.candidates.find(item => item.text === "SOXL");
  const priceCandidate = report.candidates.find(item => item.selector === "[data-chart-instrument-price]");
  assert.equal(Boolean(priceCandidate), true);
  assert.equal((priceCandidate.kinds || []).includes("price"), true);
  assert.equal((symbolCandidate?.kinds || []).includes("price"), false);
  const selectors = mapProbeToSelectors(report.candidates);
  assert.equal(selectors.symbolSelector, "span:has(+ [data-chart-instrument-price])");
  assert.equal(selectors.priceSelector, "[data-chart-instrument-price]");
  assert.notEqual(selectors.priceSelector, selectors.symbolSelector);
});


function liveDom({ confirmDelayMs, oldFillMessage }) {
  const dom = buildMidasOrderPanelDom();
  const attach = node => {
    node.parentElement = dom.root;
    dom.root.children.push(node);
  };
  const state = { confirm: midasNode({ tag: "BUTTON", text: "Onayla" }) };
  const submitClick = dom.submit.click;
  dom.submit.click = () => {
    submitClick.call(dom.submit);
    if (confirmDelayMs == null) return;
    setTimeout(() => {
      attach(midasNode({ tag: "DIV", role: "dialog", children: [state.confirm] }));
    }, confirmDelayMs);
  };
  const confirmClick = state.confirm.click;
  state.confirm.click = () => {
    confirmClick.call(state.confirm);
    if (oldFillMessage) attach(midasNode({ tag: "DIV", role: "dialog", text: oldFillMessage }));
  };
  return { dom, state };
}

async function runLiveOrder(dom) {
  const { listeners, messages } = runMidasContent(dom);
  listeners[0]({
    type: "atlas:execute-order",
    order: { clientOrderId: "bo_live", mode: "browser_live", symbol: "AAPL", side: "buy", notionalUsd: 10, expectedPrice: 190.25, maxSlippagePercent: 0.5 },
    schema: {
      selectors: {
        symbolSelector: "span:has(+ [data-chart-instrument-price])",
        buyTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`,
        sellTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`,
        amountInputSelector: `[id$="-content-buy"] form input[placeholder="0"]`,
        priceSelector: `[data-chart-instrument-price]`,
        submitButtonSelector: `[data-gtm-handle="order-submit"]`,
        confirmButtonSelector: ""
      }
    }
  });
  const started = Date.now();
  while (Date.now() - started < 12_000 && !messages.some(message => message.type === "atlas:order-result")) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return messages.find(message => message.type === "atlas:order-result")?.result;
}

test("live order waits for a late confirm dialog and leaves the fill unconfirmed", async () => {
  const { dom, state } = liveDom({ confirmDelayMs: 600, oldFillMessage: "SOXL ve AAPL limit alış emrin gerçekleşti" });
  const result = await runLiveOrder(dom);
  assert.equal(state.confirm.clicks, 1);
  assert.equal(dom.submit.clicks, 1);
  assert.equal(result.clickedConfirm, true);
  assert.equal(result.status, "submitted");
});

test("live order without a confirm dialog is submitted once and stays unconfirmed", async () => {
  const { dom } = liveDom({});
  const result = await runLiveOrder(dom);
  assert.equal(dom.submit.clicks, 1);
  assert.equal(result.status, "submitted");
  assert.equal(result.clickedConfirm, false);
});

test("the market price wins over a limit price field saved as priceSelector", async () => {
  const dom = buildMidasOrderPanelDom();
  dom.limitInput.value = "195.00";
  const { listeners, messages } = runMidasContent(dom);
  listeners[0]({
    type: "atlas:execute-order",
    order: { clientOrderId: "bo_limit", mode: "browser_dry_run", symbol: "AAPL", side: "buy", notionalUsd: 5, expectedPrice: 190.25, maxSlippagePercent: 0.5 },
    schema: {
      selectors: {
        symbolSelector: "span:has(+ [data-chart-instrument-price])",
        buyTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`,
        sellTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`,
        amountInputSelector: `[id$="-content-buy"] form input[placeholder="0"]`,
        priceSelector: 'form input[inputmode="numeric"]:not([placeholder="0"])',
        submitButtonSelector: `[data-gtm-handle="order-submit"]`,
        confirmButtonSelector: ""
      }
    }
  });
  const started = Date.now();
  while (Date.now() - started < 2000 && !messages.some(message => message.type === "atlas:order-result")) {
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const result = messages.find(message => message.type === "atlas:order-result")?.result;
  assert.equal(result?.status, "dry_run_ok", JSON.stringify(result?.trace));
});

function searchDom({ startSymbol = "AAPL", results, ignoredClicks = 0 }) {
  const dom = buildMidasOrderPanelDom();
  const attach = node => {
    node.parentElement = dom.root;
    dom.root.children.push(node);
    return node;
  };
  // The order form starts closed, as on a plain chart screen.
  const form = dom.form;
  const formHost = form.parentElement;
  formHost.hidden = true;
  const clicked = [];
  let currentId = `id-${startSymbol}`;
  const label = midasNode({ tag: "SPAN", text: startSymbol });
  const buy = attach(midasNode({
    tag: "BUTTON", text: "Al", dataGtmHandle: "chart-buy", instrumentId: currentId,
    onClick(node) { if (node.clicks > ignoredClicks) formHost.hidden = false; }
  }));
  const trigger = attach(midasNode({
    tag: "BUTTON", chartTrigger: true, children: [label],
    onClick() {
      attach(midasNode({ tag: "INPUT", type: "text", dataGtmHandle: "instrument-search-input-focus" }));
      for (const [symbol, venue] of results) {
        attach(midasNode({
          tag: "DIV", dataGtmHandle: "instrument-search-result-select", instrumentId: `id-${symbol}`,
          children: [midasNode({ tag: "P", text: symbol }), midasNode({ tag: "P", text: `${venue} • fon` })],
          onClick() {
            clicked.push(symbol);
            label.textContent = symbol;
            dom.symbol.textContent = symbol;
            buy.fields.instrumentId = `id-${symbol}`;
          }
        }));
      }
    }
  }));
  return { dom, trigger, buy, clicked };
}

async function runSearchOrder(dom, symbol, extra = {}) {
  const { listeners, messages } = runMidasContent(dom);
  listeners[0]({
    type: "atlas:execute-order",
    order: { clientOrderId: "bo_search", mode: "browser_dry_run", symbol, side: "buy", notionalUsd: 5, expectedPrice: 190.25, maxSlippagePercent: 0.5, ...extra },
    schema: {
      selectors: {
        symbolSelector: "span:has(+ [data-chart-instrument-price])",
        buyTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`,
        sellTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`,
        amountInputSelector: `[id$="-content-buy"] form input[placeholder="0"]`,
        priceSelector: `[data-chart-instrument-price]`,
        submitButtonSelector: `[data-gtm-handle="order-submit"]`,
        confirmButtonSelector: ""
      }
    }
  });
  const started = Date.now();
  while (Date.now() - started < 12_000 && !messages.some(message => message.type === "atlas:order-result")) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return messages.find(message => message.type === "atlas:order-result")?.result;
}

test("the order symbol is searched, chosen exactly and its form opened", async () => {
  const { dom, buy, clicked } = searchDom({ results: [["SOXS", "ARCA"], ["SOXL", "ARCA"]] });
  const result = await runSearchOrder(dom, "SOXL");
  assert.deepEqual(clicked, ["SOXL"]);
  assert.equal(buy.clicks, 1);
  assert.equal(result.status, "dry_run_ok", JSON.stringify(result.trace));
  assert.equal(dom.submit.clicks, 0);
});

test("a look-alike or non-US result is never chosen", async () => {
  const { dom, buy, clicked } = searchDom({ results: [["SOXS", "ARCA"], ["SOXL", "BIST"]] });
  const result = await runSearchOrder(dom, "SOXL");
  assert.deepEqual(clicked, []);
  assert.equal(buy.clicks, 0);
  assert.equal(result.status, "rejected");
  assert.match(result.reason, /bulunamadı/);
  assert.equal(dom.submit.clicks, 0);
});

// The crypto screen as read from Atlas on 27 December 2026.
function cryptoDom({ results, shown = "AAPL", minimum = 350, prices = { TL: "₺2.590.383", USD: "Alış: $50.170,60", USDT: "50.206,80 USDT" }, funded = true, wrongId = false }) {
  const ID = "id-coin";
  const clicked = [];
  const root = midasNode({ tag: "DIV", children: [] });
  const add = (parent, node) => { node.parentElement = parent; parent.children.push(node); return node; };
  const remove = node => { root.children = root.children.filter(child => child !== node); };
  const pairNodes = (coin, quote, onNext) => {
    const next = midasNode({ tag: "SPAN", role: "button", ariaLabel: "Sonraki işlem çiftine geç", text: quote, onClick: onNext });
    return { next, title: midasNode({ tag: "SPAN", children: [midasNode({ tag: "I", text: coin }), next] }) };
  };
  const world = { clicked, submitClicks: 0, amount: null, card: null };
  const trigger = add(root, midasNode({ tag: "BUTTON", chartTrigger: true, children: [midasNode({ tag: "SPAN", text: shown })], onClick() {
    const opened = [add(root, midasNode({ tag: "INPUT", type: "text", dataGtmHandle: "instrument-search-input-focus" }))];
    for (const [name, detail] of results) {
      opened.push(add(root, midasNode({ tag: "DIV", dataGtmHandle: "instrument-search-result-select", instrumentId: ID,
        children: [midasNode({ tag: "P", text: name }), midasNode({ tag: "P", text: detail })], onClick() {
          clicked.push(name);
          opened.forEach(remove);
          const [coin, quote] = name.split("/");
          trigger.children = [];
          add(trigger, pairNodes(coin, quote).title);
        } })));
    }
  } }));
  function openCard(side) {
    const quotes = Object.keys(prices);
    let index = quotes.indexOf("TL");
    const pair = pairNodes("BTC", "TL", () => {
      // As on the real screen: both names show during the change and the form is replaced by a spinner.
      const before = quotes[index];
      index = (index + 1) % quotes.length;
      pair.next.textContent = `${before}${quotes[index]}`;
      form.hidden = true;
      setTimeout(() => {
        pair.next.textContent = quotes[index];
        subtitle.textContent = prices[quotes[index]];
        form.hidden = false;
      }, 150);
    });
    const subtitle = midasNode({ tag: "P", dataSlot: "floating-popover-subtitle", text: prices.TL });
    const attributes = { type: "submit", dataGtmHandle: "order-submit", instrumentId: wrongId ? "id-other" : ID, vertical: "crypto", orderType: "market", orderSide: side };
    const submit = midasNode({ tag: "BUTTON", text: "Emir ver", ...attributes, onClick() { world.submitClicks += 1; } });
    submit.disabled = !funded;
    const step = midasNode({ tag: "BUTTON", dataGtmHandle: "multi-mode-input-step", modeKey: side === "buy" ? "AMOUNT_BASED" : "QUANTITY_BASED" });
    const cycle = midasNode({ tag: "BUTTON", dataGtmHandle: "multi-mode-input-cycle", text: "Adet", ariaLabel: "Switch to Tutar", onClick() { step.fields.modeKey = "AMOUNT_BASED"; } });
    const amount = world.amount = midasNode({ tag: "INPUT", type: "text", inputMode: "numeric", placeholder: "0" });
    amount.dispatchEvent = event => {
      if (event.type === "focusout" && Number(amount.value.replace(",", ".")) < minimum) amount.value = `₺${minimum}`;
      return true;
    };
    const form = midasNode({ tag: "FORM", children: [...(side === "sell" ? [cycle] : []), step, amount, submit] });
    const tab = name => midasNode({ tag: "BUTTON", role: "tab", id: `radix-1-trigger-${name}`, text: name === "buy" ? "Al" : "Sat" });
    world.card = add(root, midasNode({ tag: "DIV", dataSlot: "floating-popover-shell", children: [
      midasNode({ tag: "BUTTON", dataSlot: "floating-popover-close", onClick() { remove(world.card); } }),
      pair.title, subtitle, tab("buy"), tab("sell"), midasNode({ tag: "DIV", dataState: "active", children: [form] })
    ] }));
  }
  for (const side of ["buy", "sell"]) {
    add(root, midasNode({ tag: "BUTTON", dataGtmHandle: `chart-${side}`, instrumentId: ID, vertical: "crypto", onClick() { openCard(side); } }));
  }
  return { dom: { root }, world, openCard };
}

const BTC_RESULTS = [["BTC", "ARCA • Grayscale Bitcoin Mini Trust"], ["BTC/USD", "Bitcoin"], ["BTC/TL", "Bitcoin"], ["BTC/USDT", "Bitcoin"]];
const cryptoOrder = { assetClass: "crypto", notionalUsd: 10, expectedPrice: 50_000, maxSlippagePercent: 1.5 };

test("a crypto Dry-Run picks the coin's TL pair, converts the amount and never submits", async () => {
  for (const side of ["buy", "sell"]) {
    const { dom, world } = cryptoDom({ results: BTC_RESULTS });
    const result = await runSearchOrder(dom, "BTC", { ...cryptoOrder, side });
    assert.equal(result.status, "dry_run_ok", JSON.stringify(result));
    assert.deepEqual(world.clicked, ["BTC/TL"]);
    // 10 dollars at 2.590.383 / 50.206,80 lira per dollar.
    assert.equal(world.amount.value, "515,94");
    assert.equal(world.submitClicks, 0);
  }
});

test("a crypto Dry-Run passes without money but says the button is off", async () => {
  const { dom, world } = cryptoDom({ results: BTC_RESULTS, funded: false });
  const result = await runSearchOrder(dom, "BTC", cryptoOrder);
  assert.equal(result.status, "dry_run_ok");
  assert.match(result.reason, /bakiye/);
  assert.equal(world.submitClicks, 0);
});

test("a crypto order is refused when anything on the form disagrees", async () => {
  const cases = [
    [{ results: BTC_RESULTS.slice(0, 1) }, {}, /bulunamadı/],
    [{ results: BTC_RESULTS }, { mode: "browser_live" }, /canlı emir kapalı/],
    [{ results: BTC_RESULTS }, { notionalUsd: 2 }, /en az tutarı ₺350/],
    [{ results: BTC_RESULTS }, { expectedPrice: 40_000 }, /sapması/],
    [{ results: BTC_RESULTS, prices: { TL: "₺2.590.383" } }, {}, /dolar fiyatı|geçmedi|geri/],
    [{ results: BTC_RESULTS, wrongId: true }, {}, /göstermiyor/]
  ];
  await Promise.all(cases.map(async ([screen, change, reason]) => {
    const { dom, world } = cryptoDom(screen);
    const result = await runSearchOrder(dom, "BTC", { ...cryptoOrder, ...change });
    assert.equal(result?.status, "rejected", String(reason));
    assert.match(result.reason, reason);
    assert.equal(world.submitClicks, 0);
    assert.ok(!world.amount?.value, "no amount may be left behind");
  }));
});

test("a stock order closes an open coin form instead of using it", async () => {
  const { dom, world, openCard } = cryptoDom({ results: [["BTC", "ARCA • Grayscale Bitcoin Mini Trust"]] });
  openCard("buy");
  const result = await runSearchOrder(dom, "BTC", { mode: "browser_live" });
  assert.equal(result.status, "rejected");
  assert.equal(world.submitClicks, 0);
  assert.ok(!world.amount.value);
});

test("a swallowed first click on the chart button is retried once", async () => {
  const { dom, buy } = searchDom({ results: [["SOXL", "ARCA"]], ignoredClicks: 1 });
  const result = await runSearchOrder(dom, "SOXL");
  assert.equal(buy.clicks, 2);
  assert.equal(result.status, "dry_run_ok", JSON.stringify(result.trace));
});

test("a live order closes the card once Atlas empties the amount", async () => {
  for (const accepted of [true, false]) {
    const { dom } = liveDom({});
    const close = midasNode({ tag: "BUTTON", dataGtmHandle: "order-popover-close" });
    close.parentElement = dom.root;
    dom.root.children.push(close);
    const submitClick = dom.submit.click;
    dom.submit.click = () => {
      submitClick.call(dom.submit);
      if (accepted) dom.amount.value = "";
    };
    const result = await runLiveOrder(dom);
    assert.equal(result.status, "submitted");
    assert.equal(close.clicks, accepted ? 1 : 0);
  }
});

test("a decimal amount is typed the Turkish way and cleared when refused", async () => {
  for (const refused of [false, true]) {
    const dom = buildMidasOrderPanelDom();
    const { listeners, messages } = runMidasContent(dom);
    listeners[0]({
      type: "atlas:execute-order",
      order: { clientOrderId: "bo_dec", mode: "browser_dry_run", symbol: "AAPL", side: "buy", notionalUsd: 99.61, expectedPrice: refused ? 100 : 190.25, maxSlippagePercent: 0.5 },
      schema: {
        selectors: {
          symbolSelector: "span:has(+ [data-chart-instrument-price])",
          buyTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`,
          sellTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`,
          amountInputSelector: `[id$="-content-buy"] form input[placeholder="0"]`,
          priceSelector: `[data-chart-instrument-price]`,
          submitButtonSelector: `[data-gtm-handle="order-submit"]`,
          confirmButtonSelector: ""
        }
      }
    });
    const started = Date.now();
    while (Date.now() - started < 12_000 && !messages.some(message => message.type === "atlas:order-result")) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const result = messages.find(message => message.type === "atlas:order-result")?.result;
    assert.equal(result.status, refused ? "rejected" : "dry_run_ok");
    assert.equal(dom.amount.value, refused ? "" : "99,61");
  }
});

test("an order card left open is closed with its close button before the next order", async () => {
  const { dom } = liveDom({});
  const close = midasNode({ tag: "BUTTON", dataGtmHandle: "order-popover-close" });
  const trigger = midasNode({ tag: "BUTTON", chartTrigger: true, children: [midasNode({ tag: "SPAN", text: "DELL" })] });
  for (const node of [close, trigger]) {
    node.parentElement = dom.root;
    dom.root.children.push(node);
  }
  const result = await runLiveOrder(dom);
  assert.equal(close.clicks, 1);
  assert.equal(result.status, "rejected");
});

test("without a chart the chart module is added before the order", async () => {
  const dom = buildMidasOrderPanelDom();
  const attach = node => {
    node.parentElement = dom.root;
    dom.root.children.push(node);
    return node;
  };
  dom.submit.hidden = true;
  const trigger = midasNode({ tag: "BUTTON", chartTrigger: true, children: [midasNode({ tag: "SPAN", text: "AAPL" })] });
  const other = midasNode({ tag: "BUTTON", text: "Takip listesi", dataGtmHandle: "module-add-select" });
  const choice = midasNode({ tag: "BUTTON", text: "Gelişmiş grafik", dataGtmHandle: "module-add-select", onClick: () => {
    attach(trigger);
    dom.submit.hidden = false;
  } });
  const open = attach(midasNode({ tag: "BUTTON", dataGtmHandle: "module-add-open", onClick: () => { attach(other); attach(choice); } }));
  const { listeners, messages } = runMidasContent(dom);
  listeners[0]({
    type: "atlas:execute-order",
    order: { clientOrderId: "bo_add", mode: "browser_dry_run", symbol: "AAPL", side: "buy", notionalUsd: 5, expectedPrice: 190.25, maxSlippagePercent: 0.5 },
    schema: {
      selectors: {
        symbolSelector: "span:has(+ [data-chart-instrument-price])",
        buyTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`,
        sellTabSelector: `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`,
        amountInputSelector: `[id$="-content-buy"] form input[placeholder="0"]`,
        priceSelector: `[data-chart-instrument-price]`,
        submitButtonSelector: `[data-gtm-handle="order-submit"]`,
        confirmButtonSelector: ""
      }
    }
  });
  const started = Date.now();
  while (Date.now() - started < 12_000 && !messages.some(message => message.type === "atlas:order-result")) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const result = messages.find(message => message.type === "atlas:order-result")?.result;
  assert.equal(open.clicks, 1);
  assert.equal(choice.clicks, 1);
  assert.equal(other.clicks, 0);
  assert.equal(result.status, "dry_run_ok");
});

test("without a chart a separate view is used and a live order returns to the user's view", async () => {
  const { dom } = liveDom({});
  const attach = node => {
    node.parentElement = dom.root;
    dom.root.children.push(node);
    return node;
  };
  dom.submit.hidden = true;
  const tab = (id, active) => midasNode({ tag: "BUTTON", dataGtmHandle: "dashboard-tab-switch", dashboardId: id, dashboardActive: active });
  const mine = attach(tab("mine", "true"));
  const trigger = midasNode({ tag: "BUTTON", chartTrigger: true, children: [midasNode({ tag: "SPAN", text: "AAPL" })] });
  let bot = null;
  const create = attach(midasNode({ tag: "BUTTON", dataGtmHandle: "dashboard-create", onClick: () => {
    bot = attach(tab("bot", "false"));
    attach(midasNode({ tag: "BUTTON", dataGtmHandle: "module-add-open", onClick: () => {
      attach(midasNode({ tag: "BUTTON", text: "Gelişmiş grafik", dataGtmHandle: "module-add-select", onClick: () => {
        attach(trigger);
        dom.submit.hidden = false;
      } }));
    } }));
  } }));
  const result = await runLiveOrder(dom);
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(result.status, "submitted");
  assert.equal(create.clicks, 1);
  assert.equal(bot.clicks, 1);
  assert.equal(mine.clicks, 1);
});

test("a chart already in another view is used instead of creating one", async () => {
  const { dom } = liveDom({});
  const attach = node => {
    node.parentElement = dom.root;
    dom.root.children.push(node);
    return node;
  };
  dom.submit.hidden = true;
  const trigger = midasNode({ tag: "BUTTON", chartTrigger: true, children: [midasNode({ tag: "SPAN", text: "AAPL" })] });
  attach(midasNode({ tag: "BUTTON", dataGtmHandle: "dashboard-tab-switch", dashboardId: "mine", dashboardActive: "true" }));
  const chartView = attach(midasNode({ tag: "BUTTON", dataGtmHandle: "dashboard-tab-switch", dashboardId: "charts", onClick: () => {
    if (trigger.parentElement) return;
    attach(trigger);
    dom.submit.hidden = false;
  } }));
  const create = attach(midasNode({ tag: "BUTTON", dataGtmHandle: "dashboard-create" }));
  const result = await runLiveOrder(dom);
  assert.equal(result.status, "submitted");
  assert.equal(create.clicks, 0);
  assert.ok(chartView.clicks >= 1);
});
