import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const contentScript = await readFile(new URL("../apps/atlas-extension/content.js", import.meta.url), "utf8");
const backgroundScript = await readFile(new URL("../apps/atlas-extension/background.js", import.meta.url), "utf8");

function documentQuerySelectors(source) {
  const selectors = [...source.matchAll(/document\.querySelectorAll\((['"`])([\s\S]*?)\1\)/g)].map(match => match[2]);
  for (const match of source.matchAll(/queryAllFrom\(document,\s*([A-Z_]+|['"`][\s\S]*?['"`])\)/g)) {
    const token = match[1];
    if (/^[A-Z_]+$/.test(token)) {
      const constant = source.match(new RegExp(`${token} = (['"\`])([\\s\\S]*?)\\1`));
      if (constant) selectors.push(constant[2].replace(/\\"/g, '"'));
    } else {
      selectors.push(token.slice(1, -1));
    }
  }
  return selectors;
}

function selectorParts(selector) {
  return String(selector || "").split(",").map(part => part.trim()).filter(Boolean);
}

test("content.js does not observe document.body or read innerText", () => {
  assert.equal(contentScript.includes("MutationObserver"), false);
  assert.equal(contentScript.includes("innerText"), false);
  assert.match(contentScript, /cell\?\.textContent \|\| ""/);
  assert.match(contentScript, /requestIdleCallback/);
  assert.match(contentScript, /timeout: 1500/);
  assert.equal(contentScript.includes("captureInterval"), false);
  assert.equal(/setInterval\s*\(/.test(contentScript), false);
});

test("content.js avoids full-document div, span, and bare aria-label scans", () => {
  const selectors = documentQuerySelectors(contentScript);
  assert.equal(selectors.length > 0, true);
  for (const selector of selectors) {
    for (const part of selectorParts(selector)) {
      assert.equal(part === "*", false, `full-document star query: ${selector}`);
      assert.equal(part === "[aria-label]", false, `bare aria-label query: ${selector}`);
      assert.equal(/\bdiv\b/.test(part), false, `full-document div query: ${selector}`);
      assert.equal(/\bspan\b/.test(part), false, `full-document span query: ${selector}`);
    }
  }
  assert.equal(contentScript.includes('querySelectorAll("th, td, span, div, [role=\'columnheader\']")'), false);
  assert.match(contentScript, /WATCHLIST_ROOT_SELECTOR = "h1, h2, h3, h4, \[role='heading'\], \[role='combobox'\], \[aria-label=\\"Takip listesi seç\\"\], header, \[role='toolbar'\]"/);
  assert.match(contentScript, /createTreeWalker/);
  assert.match(contentScript, /TEXT_NODE_VISIT_CAP = 2500/);
  assert.match(contentScript, /node\.nodeValue \|\| ""\)\.trim\(\)/);
  assert.match(contentScript, /symbolTops = symbols\.map/);
  assert.match(contentScript, /const cellRects = cells/);
});

test("background.js uses slower capture and order polls and skips duplicate tab refresh", () => {
  assert.match(backgroundScript, /ORDER_POLL_MS = 4000/);
  assert.match(backgroundScript, /CAPTURE_POLL_MS = 15_000/);
  assert.match(backgroundScript, /state\.tabIds\.includes\(tabId\)/);
  assert.equal(/ensureCaptureOnTab\(tabId\)\.then\(\(\) => refreshOpenAtlasTabs/.test(backgroundScript), false);
});
