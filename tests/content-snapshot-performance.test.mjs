import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const contentScript = await readFile(new URL("../apps/atlas-extension/content.js", import.meta.url), "utf8");

function matchesSimple(node, part) {
  const token = part.trim();
  if (!token) return false;
  if (token === "*") return true;
  const attrOnly = token.match(/^\[([^\]=]+)(?:=['"]?([^'"\]]+)['"]?)?\]$/);
  if (attrOnly) {
    const value = node.getAttribute(attrOnly[1]);
    if (value == null) return false;
    return attrOnly[2] == null ? true : value === attrOnly[2];
  }
  const tagAttr = token.match(/^([a-zA-Z][\w-]*)\[([^\]=]+)(?:=['"]?([^'"\]]+)['"]?)?\]$/);
  if (tagAttr) {
    if (node.tagName !== tagAttr[1].toUpperCase()) return false;
    const value = node.getAttribute(tagAttr[2]);
    if (value == null) return false;
    return tagAttr[3] == null ? true : value === tagAttr[3];
  }
  if (/^[a-zA-Z][\w-]*$/.test(token)) return node.tagName === token.toUpperCase();
  return false;
}

function matchesSelector(node, selector) {
  return String(selector || "").split(",").some(part => {
    const tokens = part.trim().split(/\s+/);
    return matchesSimple(node, tokens[tokens.length - 1] || "");
  });
}

function descendants(root) {
  const out = [];
  const stack = [...(root.children || [])];
  while (stack.length) {
    const node = stack.pop();
    out.push(node);
    const children = node.children || [];
    for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
  }
  return out;
}

function makeNode({ tag = "DIV", text = "", ariaLabel = null, role = null, width = 40, height = 16, x = 0, y = 0 } = {}, stats) {
  const node = {
    tagName: tag,
    innerText: text,
    textContent: text,
    children: [],
    parentElement: null,
    hidden: false,
    offsetParent: null,
    getAttribute(name) {
      if (name === "aria-label") return ariaLabel;
      if (name === "role") return role;
      return null;
    },
    getBoundingClientRect() {
      stats.layoutReads += 1;
      return { x, y, left: x, right: x + width, top: y, bottom: y + height, width, height };
    },
    querySelectorAll(selector) {
      stats.queries.push(selector);
      if (selector === "*" || String(selector).split(",").some(part => part.trim() === "*")) stats.starQueries += 1;
      return descendants(node).filter(child => matchesSelector(child, selector));
    },
    querySelector(selector) {
      return node.querySelectorAll(selector)[0] || null;
    },
    contains(other) {
      let current = other;
      while (current) {
        if (current === node) return true;
        current = current.parentElement;
      }
      return false;
    }
  };
  return node;
}

function attach(parent, child) {
  child.parentElement = parent;
  child.offsetParent = parent;
  parent.children.push(child);
  return child;
}

function buildLargePage({ withWatchlist = false } = {}) {
  const stats = { queries: [], starQueries: 0, layoutReads: 0, styleReads: 0 };
  const body = makeNode({ tag: "BODY", width: 1400, height: 900 }, stats);
  body.offsetParent = null;
  for (let branch = 0; branch < 40; branch += 1) {
    let nest = attach(body, makeNode({ tag: "DIV", width: 200, height: 80, y: branch * 8 }, stats));
    for (let depth = 0; depth < 8; depth += 1) {
      nest = attach(nest, makeNode({ tag: "DIV", width: 180, height: 70 }, stats));
      for (let leaf = 0; leaf < 9; leaf += 1) {
        const index = branch * 80 + depth * 9 + leaf;
        attach(nest, makeNode({
          tag: leaf % 2 === 0 ? "DIV" : "SPAN",
          text: index % 17 === 0 ? `Hücre ${index}` : "",
          width: 24 + (index % 9),
          height: 12,
          x: index % 40,
          y: index % 60
        }, stats));
      }
    }
  }

  if (withWatchlist) {
    const moduleRoot = attach(body, makeNode({ width: 700, height: 500 }, stats));
    const header = attach(moduleRoot, makeNode({ tag: "HEADER", width: 700, height: 44 }, stats));
    attach(header, makeNode({ tag: "DIV", text: "Takip Ettiklerim", width: 180, height: 32 }, stats));
    for (const [symbol, price, y] of [["SYNTH", "$12,34", 0], ["OTHER", "$56,78", 36]]) {
      const symbolRow = attach(moduleRoot, makeNode({ width: 100, height: 36, x: 0, y }, stats));
      attach(symbolRow, makeNode({ tag: "P", text: symbol, width: 50, height: 16, x: 12, y: y + 10 }, stats));
      const row = attach(moduleRoot, makeNode({ width: 700, height: 36, x: 120, y }, stats));
      const priceCell = attach(row, makeNode({ width: 130, height: 36, x: 380, y }, stats));
      attach(priceCell, makeNode({ tag: "SPAN", text: price, ariaLabel: `Son fiyat ${price}`, width: 80, height: 24, x: 390, y: y + 6 }, stats));
    }
  }

  const document = {
    hidden: false,
    body,
    documentElement: body,
    querySelectorAll(selector) {
      stats.queries.push(selector);
      if (selector === "*" || String(selector).split(",").some(part => part.trim() === "*")) stats.starQueries += 1;
      return descendants(body).filter(node => matchesSelector(node, selector));
    },
    querySelector(selector) {
      return document.querySelectorAll(selector)[0] || null;
    }
  };
  return { document, stats, nodeCount: descendants(body).length };
}

function runSnapshot(document, stats) {
  const messages = [];
  const listeners = [];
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
    getComputedStyle: () => {
      stats.styleReads += 1;
      return { display: "block", visibility: "visible", opacity: "1", position: "static" };
    },
    MutationObserver: class { observe() {} disconnect() {} },
    requestIdleCallback(callback) { callback({ didTimeout: false, timeRemaining: () => 50 }); return 1; },
    cancelIdleCallback() {},
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    Node: { TEXT_NODE: 3 },
    NodeFilter: { SHOW_TEXT: 4 }
  };
  context.globalThis = context;
  vm.runInNewContext(contentScript, context);
  const started = Date.now();
  listeners[0]({ type: "atlas:begin-capture" });
  return { messages, elapsedMs: Date.now() - started };
}

test("snapshot extraction stays cheap on a 3,000-node page with no watchlist", () => {
  const { document, stats, nodeCount } = buildLargePage();
  assert.equal(nodeCount >= 3000, true);
  const { messages, elapsedMs } = runSnapshot(document, stats);
  assert.equal(elapsedMs < 100, true, `snapshot took ${elapsedMs}ms`);
  assert.equal(stats.starQueries, 0);
  assert.equal(stats.queries.some(selector => selector === "*"), false);
  assert.equal(stats.queries.length < 80, true, `too many DOM queries: ${stats.queries.length}`);
  assert.equal(messages.some(message => message.type === "atlas:visible-snapshot"), false);
  assert.equal(messages.some(message => message.type === "atlas:bridge-status" && message.status === "no-table"), true);
});

test("watchlist capture still works after the bounded snapshot scan", () => {
  const { document, stats } = buildLargePage({ withWatchlist: true });
  const { messages, elapsedMs } = runSnapshot(document, stats);
  const snapshot = messages.find(message => message.type === "atlas:visible-snapshot")?.payload;
  assert.equal(elapsedMs < 100, true, `watchlist snapshot took ${elapsedMs}ms`);
  assert.equal(stats.starQueries, 0);
  assert.equal(snapshot?.schema, "atlas.visible-quotes.v1");
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot?.rows)), [["SYNTH", "$12,34"], ["OTHER", "$56,78"]]);
});

test("content.js no longer walks every leaf or rescans div/span across 24 ancestors", () => {
  assert.equal(contentScript.includes('document.querySelectorAll("*")'), false);
  assert.equal(contentScript.includes('querySelectorAll("h1, h2, h3, h4, [role=\'heading\'], button, [role=\'combobox\'], div, span")'), false);
  assert.match(contentScript, /SNAPSHOT_BUDGET_MS = 20/);
  assert.match(contentScript, /findWatchlistRoots/);
  assert.match(contentScript, /textContent \|\| ""\)\.trim\(\)/);
});
