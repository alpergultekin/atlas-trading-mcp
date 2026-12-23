import test from "node:test";
import assert from "node:assert/strict";
import { ATLAS_QUOTE_MAX_AGE_MS, evaluateSnapshotFreshness } from "../packages/core/snapshot-status.mjs";

const snapshot = {
  capturedAt: "2026-12-18T13:00:00.000Z",
  receivedAt: "2026-12-18T13:00:00.500Z"
};

test("freshness is based on local capture time and returns no upstream timestamp", () => {
  const status = evaluateSnapshotFreshness(snapshot, Date.parse("2026-12-18T13:00:10.000Z"));
  assert.equal(status.connected, true);
  assert.equal(status.ageMs, 10_000);
  assert.equal(status.sourceTimestamp, null);
});

test("keeps Atlas quotes fresh across background-tab delays inside the 90s window", () => {
  const status = evaluateSnapshotFreshness(snapshot, Date.parse("2026-12-18T13:00:45.000Z"));
  assert.equal(ATLAS_QUOTE_MAX_AGE_MS, 90_000);
  assert.equal(status.connected, true);
  assert.equal(status.stale, false);
  assert.equal(status.ageMs, 45_000);
});

test("marks an old capture stale even when the file was received recently", () => {
  const status = evaluateSnapshotFreshness({ ...snapshot, receivedAt: "2026-12-18T13:01:40.000Z" }, Date.parse("2026-12-18T13:02:00.000Z"));
  assert.equal(status.connected, false);
  assert.equal(status.stale, true);
});

test("fails closed on invalid or future timestamps", () => {
  assert.equal(evaluateSnapshotFreshness({ ...snapshot, capturedAt: "bad" }, Date.parse("2026-12-18T13:00:00.000Z")).connected, false);
  assert.equal(evaluateSnapshotFreshness({ ...snapshot, capturedAt: "2026-12-18T13:01:00.000Z" }, Date.parse("2026-12-18T13:00:00.000Z")).stale, true);
});

