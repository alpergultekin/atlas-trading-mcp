import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("extension manifest and popup versions match package.json", async () => {
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const manifest = JSON.parse(await readFile(new URL("../apps/atlas-extension/manifest.json", import.meta.url), "utf8"));
  const popup = await readFile(new URL("../apps/atlas-extension/popup.html", import.meta.url), "utf8");
  assert.equal(manifest.version, pkg.version);
  assert.match(popup, new RegExp(`<span class="version">${pkg.version.replaceAll(".", "\\.")}</span>`));
  assert.match(popup, /<html lang="tr">/);
});
