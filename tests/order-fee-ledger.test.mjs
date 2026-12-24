import assert from "node:assert/strict";
import test from "node:test";
import { applyLedgerOrder, createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { createBrowserOrderQueue } from "../packages/core/browser-order-queue.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

test("both fees reduce cash and the realized result", () => {
  let ledger = createPaperLedger({ ...DEFAULT_RISK_POLICY, capital: 1000 });
  ledger = applyLedgerOrder({ ledger, side: "buy", symbol: "AAPL", quantity: 1, price: 100, fee: 1.5 });
  assert.equal(ledger.cash, 898.5);
  ledger = createPaperLedger({ ...DEFAULT_RISK_POLICY, capital: 1000 }, ledger);
  ledger = applyLedgerOrder({ ledger, side: "sell", symbol: "AAPL", quantity: 1, price: 106, fee: 1.5 });
  assert.equal(ledger.cash, 1003);
  assert.equal(ledger.trades[0].realizedPnl, 3);
});

test("a Dry-Run order is booked only after the form was filled", async () => {
  const files = new Map();
  const queue = createBrowserOrderQueue({
    reader: async (name, fallback) => files.get(name) ?? fallback,
    writer: async (name, value) => { files.set(name, structuredClone(value)); }
  });
  const order = { mode: "browser_dry_run", sleeveId: "sleeve-1", symbol: "AAPL", side: "buy", notionalUsd: 5, expectedPrice: 10 };
  for (const [id, status, booked] of [["bo_no", "rejected", 0], ["bo_yes", "dry_run_ok", 1]]) {
    await queue.enqueue({ ...order, clientOrderId: id, bookOnResult: true });
    assert.equal(queue.inFlightDryRun("sleeve-1")?.clientOrderId, id);
    await queue.claim();
    await queue.report(id, { status });
    assert.equal(queue.unappliedFills().length, booked);
  }
  assert.equal(queue.recentlyRejected("sleeve-1", "AAPL", "buy", 60_000), true);
});
