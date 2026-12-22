import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDataDirectory, getQuoteSnapshotPath, getSnapshotPath } from "../packages/core/storage-path.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("uses per-user macOS application support path", () => {
  assert.equal(getDataDirectory("darwin", "/Users/example", {}), "/Users/example/Library/Application Support/Atlas Trading");
});

test("uses Linux XDG data directory when configured", () => {
  assert.equal(getDataDirectory("linux", "/home/example", { XDG_DATA_HOME: "/home/example/.data" }), "/home/example/.data/atlas-trading");
});

test("expands a home-relative override", () => {
  assert.equal(getDataDirectory("linux", "/home/example", { ATLAS_TRADING_HOME: "~/private-atlas" }), "/home/example/private-atlas");
});

test("stores the latest snapshot under the data directory", () => {
  assert.equal(getSnapshotPath("linux", "/home/example", {}), path.join("/home/example", ".local/share/atlas-trading/latest-atlas-snapshot.json"));
});

test("stores Atlas quotes in a separate local snapshot file", () => {
  assert.equal(getQuoteSnapshotPath("linux", "/home/example", {}), path.join("/home/example", ".local/share/atlas-trading/latest-atlas-quotes.json"));
});

test("JavaScript and Python resolve the same Atlas data directories", () => {
  const scenarios = [
    { platform: "darwin", home: "/Users/example", env: {} },
    { platform: "linux", home: "/home/example", env: {} },
    { platform: "linux", home: "/home/example", env: { XDG_DATA_HOME: "/home/example/.data" } },
    { platform: "win32", home: "C:\\Users\\example", env: { LOCALAPPDATA: "C:\\Users\\example\\AppData\\Local" } },
    { platform: "linux", home: "/home/example", env: { ATLAS_TRADING_HOME: "/tmp/atlas-home" } },
    { platform: "linux", home: "/home/example", env: { ATLAS_TRADING_HOME: "~/private-atlas" } },
    { platform: "darwin", home: "/Users/example", env: { ATLAS_TRADING_HOME: "~/Library/AtlasOverride" } }
  ];
  const python = spawnSync("python3", ["-c", `
import json, sys
sys.path.insert(0, ${JSON.stringify(path.join(root, "apps/mcp-server"))})
from storage_path import data_directory
scenarios = json.loads(sys.stdin.read())
print(json.dumps([str(data_directory(item["platform"], item["home"], item["env"])) for item in scenarios]))
`], { input: JSON.stringify(scenarios), encoding: "utf8" });
  assert.equal(python.status, 0, python.stderr);
  const pythonPaths = JSON.parse(python.stdout);
  const jsPaths = scenarios.map(item => getDataDirectory(item.platform, item.home, item.env));
  assert.deepEqual(pythonPaths, jsPaths);
});
