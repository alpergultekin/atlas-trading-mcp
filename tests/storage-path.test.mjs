import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { getDataDirectory, getQuoteSnapshotPath, getSnapshotPath } from "../packages/core/storage-path.mjs";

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
