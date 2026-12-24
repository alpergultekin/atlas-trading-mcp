import assert from "node:assert/strict";
import test from "node:test";
import { createBrowserOrderQueue, isUnresolvedLiveOrder } from "../packages/core/browser-order-queue.mjs";

function setup() {
  const files = new Map();
  const clock = { now: Date.parse("2026-12-23T12:00:00.000Z") };
  const queue = createBrowserOrderQueue({
    reader: async (name, fallback) => files.get(name) ?? fallback,
    writer: async (name, value) => { files.set(name, structuredClone(value)); },
    nowFn: () => clock.now
  });
  const order = { clientOrderId: "bo_live", mode: "browser_live", symbol: "AAPL", side: "buy", notionalUsd: 5, expectedPrice: 10 };
  return { queue, clock, order };
}

test("a claimed live order without a report is unknown, not expired, and still counts", async () => {
  const { queue, clock, order } = setup();
  await queue.enqueue(order);
  await queue.claim();
  clock.now += 31_000;
  const [listed] = await queue.list();
  assert.equal(listed.status, "submitted");
  assert.equal(isUnresolvedLiveOrder(listed), true);
  assert.equal(queue.liveOrdersToday("2026-12-23"), 1);
  const late = await queue.report("bo_live", { status: "filled" });
  assert.equal(late.status, "filled");
  assert.equal(queue.unappliedFills().length, 1);
  await queue.markApplied("bo_live");
  assert.equal(queue.unresolvedLive().length, 0);
});

test("only an unknown live order can be resolved by hand", async () => {
  const { queue, order } = setup();
  await queue.enqueue(order);
  await assert.rejects(() => queue.resolve("bo_live", "filled"), /belirsiz/);
  await queue.claim();
  await queue.report("bo_live", { status: "submitted" });
  await assert.rejects(() => queue.report("bo_live", { status: "filled" }), /ikinci kez/);
  const resolved = await queue.resolve("bo_live", "not_filled");
  assert.equal(resolved.status, "rejected");
  assert.equal(queue.unresolvedLive().length, 0);
  assert.equal(queue.unappliedFills().length, 0);
});
