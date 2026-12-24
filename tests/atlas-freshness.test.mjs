import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBotService } from "../packages/core/bot-service.mjs";
import { mergeAtlasLiveQuotes } from "../packages/core/atlas-live-quotes.mjs";
import { ATLAS_QUOTE_MAX_AGE_MS, evaluateSnapshotFreshness } from "../packages/core/snapshot-status.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

function store(directory) {
  return {
    reader: async (name, fallback) => {
      try { return JSON.parse(await fs.readFile(path.join(directory, name), "utf8")); } catch { return fallback; }
    },
    writer: async (name, value) => {
      await fs.mkdir(directory, { recursive: true });
      await fs.writeFile(path.join(directory, name), JSON.stringify(value, null, 2));
    }
  };
}

test("extension keeps pushing visible Atlas quotes while the dashboard tab is in front", async () => {
  const background = await readFile(new URL("../apps/atlas-extension/background.js", import.meta.url), "utf8");
  const content = await readFile(new URL("../apps/atlas-extension/content.js", import.meta.url), "utf8");
  const manifest = JSON.parse(await readFile(new URL("../apps/atlas-extension/manifest.json", import.meta.url), "utf8"));
  assert.equal(manifest.permissions.includes("alarms"), true);
  assert.deepEqual(manifest.host_permissions, ["https://atlas.getmidas.com/*", "http://127.0.0.1:4173/*", "http://localhost:4173/*"]);
  assert.match(background, /chrome\.alarms/);
  assert.match(background, /atlas-visible-quote-refresh/);
  assert.match(background, /https:\/\/atlas\.getmidas\.com\/\*/);
  assert.match(background, /atlas:request-snapshot/);
  assert.match(background, /CAPTURE_POLL_MS = 15_000/);
  assert.match(background, /ORDER_POLL_MS = 4000/);
  assert.match(content, /atlas:request-snapshot/);
  assert.match(content, /document\.hidden/);
  assert.match(content, /scheduleIdleSnapshot\(\{ force: true/);
  assert.equal(/fetch\(['"]https?:\/\//.test(background), false);
  assert.equal(/fetch\(['"]https?:\/\//.test(content), false);
});

test("Atlas quotes aged 45s stay live while a 2-minute-old snapshot fails closed", () => {
  const capturedAt = "2026-12-21T15:00:00.000Z";
  const snapshot = { capturedAt, receivedAt: capturedAt };
  const stillFresh = evaluateSnapshotFreshness(snapshot, Date.parse("2026-12-21T15:00:45.000Z"), ATLAS_QUOTE_MAX_AGE_MS);
  const closedTab = evaluateSnapshotFreshness(snapshot, Date.parse("2026-12-21T15:02:00.000Z"), ATLAS_QUOTE_MAX_AGE_MS);
  assert.equal(stillFresh.connected, true);
  assert.equal(closedTab.connected, false);
  assert.equal(closedTab.stale, true);

  const watchlist = {
    connected: true,
    stale: false,
    snapshot: {
      capturedAt,
      quotes: [{ symbol: "NVDA", market: "US", currency: "USD", price: 140 }]
    }
  };
  const mergedFresh = mergeAtlasLiveQuotes(watchlist, [], Date.parse("2026-12-21T15:00:45.000Z"));
  const mergedStale = mergeAtlasLiveQuotes({ ...watchlist, connected: false, stale: true }, [], Date.parse("2026-12-21T15:02:00.000Z"));
  assert.equal(mergedFresh.connected, true);
  assert.equal(mergedStale.connected, false);
});

test("bot keeps Atlas Canlı when background quotes are 45s old and falls back after the tab stops sending", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-freshness-"));
  const files = store(directory);
  const now = "2026-12-21T15:00:45.000Z";
  let ageMs = 45_000;
  let stale = false;
  const bot = createBotService({
    directory,
    ...files,
    nowFn: () => Date.parse(now),
    loadQuotes: async () => ({
      connected: !stale,
      stale,
      ageMs,
      snapshot: {
        capturedAt: new Date(Date.parse(now) - ageMs).toISOString(),
        quotes: [{ symbol: "NVDA", price: 140, currency: "USD", market: "US" }]
      }
    }),
    loadIntraday: async () => null,
    loadBars: async () => []
  });
  await bot.ready();
  await bot.putPolicy(DEFAULT_RISK_POLICY);
  const live = await bot.start();
  assert.equal(live.dataSource, "atlas-live");
  assert.equal(live.dataSourceLabel, "Atlas Canlı");
  assert.equal(live.atlasMaxAgeMs, 90_000);

  ageMs = 120_000;
  stale = true;
  const fallen = await bot.cycle({ force: true });
  assert.notEqual(fallen.dataSource, "atlas-live");
  assert.match(fallen.fallbackReason || "", /120 sn|Atlas/);
  await fs.rm(directory, { recursive: true, force: true });
});
