import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyCapitalDelta, applyLedgerOrder, createPaperLedger, ledgerDrawdownPercent, ledgerEquity, PAPER_LEDGER_FILE } from "../packages/core/paper-ledger.mjs";
import { appendDecision, readDecisions } from "../packages/core/decision-log.mjs";
import { preserveLegacyPaperFiles } from "../packages/core/legacy-paper.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

test("single paper ledger persists cash, positions, and realized profit across reload", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-ledger-"));
  let ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  ledger = applyLedgerOrder({ ledger, side: "buy", symbol: "SOXL", quantity: 2, price: 40, stop: 38.8, target: 42.4, reason: "test buy", time: "2026-12-21T15:00:00.000Z" });
  ledger = applyLedgerOrder({ ledger, side: "sell", symbol: "SOXL", quantity: 2, price: 50, reason: "test sell", time: "2026-12-21T15:10:00.000Z" });
  assert.equal(ledger.cash, 120);
  assert.equal(ledger.positions.length, 0);
  await fs.writeFile(path.join(directory, PAPER_LEDGER_FILE), JSON.stringify(ledger));
  const reloaded = createPaperLedger(DEFAULT_RISK_POLICY, JSON.parse(await fs.readFile(path.join(directory, PAPER_LEDGER_FILE), "utf8")));
  assert.equal(reloaded.cash, 120);
  assert.equal(ledgerEquity(reloaded), 120);
  assert.equal(reloaded.trades[0].realizedPnl, 20);
  await fs.rm(directory, { recursive: true, force: true });
});

test("applyCapitalDelta preserves an open position and avoids a false drawdown", () => {
  let ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  ledger = applyLedgerOrder({
    ledger, side: "buy", symbol: "AAPL", quantity: 0.5, price: 100,
    stop: 97, target: 106, reason: "test buy", time: "2026-12-21T15:00:00.000Z"
  });
  const cashBefore = ledger.cash;
  const peakBefore = ledger.equityPeak;
  const dayStartBefore = ledger.dayStartEquity;
  const drawdownBefore = ledgerDrawdownPercent(ledger);
  const next = applyCapitalDelta(ledger, 10_000);
  assert.equal(next.positions.length, 1);
  assert.equal(next.positions[0].symbol, "AAPL");
  assert.equal(next.trades.length, 1);
  assert.equal(next.capital, 10_000);
  assert.equal(next.cash, cashBefore + 9_900);
  assert.equal(ledgerEquity(next), ledgerEquity(ledger) + 9_900);
  assert.equal(next.equityPeak, peakBefore + 9_900);
  assert.equal(next.dayStartEquity, dayStartBefore + 9_900);
  assert.equal(ledgerDrawdownPercent(next) <= drawdownBefore + 0.01, true);
});

test("applyCapitalDelta rejects a capital cut that would make cash negative", () => {
  let ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  ledger = applyLedgerOrder({
    ledger, side: "buy", symbol: "AAPL", quantity: 0.8, price: 100,
    reason: "test buy", time: "2026-12-21T15:00:00.000Z"
  });
  assert.equal(ledger.cash, 20);
  assert.throws(() => applyCapitalDelta(ledger, 10), /nakit yetersiz|Paper bakiyesini sıfırla/);
  assert.equal(ledger.cash, 20);
});

test("ledger cash never goes negative and sell cannot exceed the position", () => {
  const ledger = createPaperLedger(DEFAULT_RISK_POLICY);
  assert.throws(() => applyLedgerOrder({ ledger, side: "buy", symbol: "SOXL", quantity: 10, price: 40 }), /nakit/);
  const opened = applyLedgerOrder({ ledger, side: "buy", symbol: "SOXL", quantity: 1, price: 40 });
  assert.throws(() => applyLedgerOrder({ ledger: opened, side: "sell", symbol: "SOXL", quantity: 2, price: 40 }), /pozisyon/);
});

test("decision log writes structured paper cycle entries", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-decisions-"));
  await appendDecision({
    time: "2026-12-21T15:00:00.000Z",
    mode: "breakout",
    symbol: "AAPL",
    action: "buy",
    reason: "Açılış aralığı kırılımı ve geri test",
    price: 101.5,
    quantity: 0.9,
    checks: [{ name: "killSwitch", passed: true }, { name: "dailyLoss", passed: true }],
    dataAgeMs: 800
  }, { directory });
  const decisions = await readDecisions({ directory, limit: 10 });
  assert.equal(decisions.length, 1);
  assert.equal(decisions[0].execution, "paper");
  assert.equal(decisions[0].mode, "breakout");
  assert.equal(decisions[0].action, "buy");
  assert.equal(decisions[0].checks[0].name, "killSwitch");
  await fs.rm(directory, { recursive: true, force: true });
});

test("legacy paper files are copied and originals stay on disk", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-legacy-"));
  await fs.writeFile(path.join(directory, "atlas-multi-paper.json"), JSON.stringify({ cash: 100 }));
  const result = await preserveLegacyPaperFiles({ directory });
  assert.equal(result.originalsRetained, true);
  assert.equal(result.browserAccountMerged, false);
  assert.equal(await fs.readFile(path.join(directory, "atlas-multi-paper.json"), "utf8"), JSON.stringify({ cash: 100 }));
  assert.equal(await fs.readFile(path.join(directory, "legacy", "atlas-multi-paper.json"), "utf8"), JSON.stringify({ cash: 100 }));
  await fs.rm(directory, { recursive: true, force: true });
});
