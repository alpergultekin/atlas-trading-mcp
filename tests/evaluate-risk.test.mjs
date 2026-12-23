import test from "node:test";
import assert from "node:assert/strict";
import { evaluateRisk } from "../packages/core/evaluate-risk.mjs";
import { createPaperLedger } from "../packages/core/paper-ledger.mjs";
import { DEFAULT_RISK_POLICY } from "../packages/core/risk-policy.mjs";

const policy = { ...DEFAULT_RISK_POLICY, allowedSymbols: [] };
const now = Date.parse("2026-12-21T15:00:00.000Z");

function quotes(prices = { SOXL: 40 }, extra = {}) {
  return {
    connected: true,
    stale: false,
    ageMs: 500,
    snapshot: {
      capturedAt: new Date(now - 500).toISOString(),
      quotes: Object.entries(prices).map(([symbol, price]) => ({ symbol, price, currency: "USD", market: "US" }))
    },
    ...extra
  };
}

function buy(overrides = {}) {
  return evaluateRisk({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4, ...overrides.decision },
    ledger: overrides.ledger || createPaperLedger(policy),
    policy: { ...policy, ...overrides.policy },
    quotes: overrides.quotes === undefined ? quotes() : overrides.quotes,
    clock: { now, date: "2026-12-21", minute: 600 }
  });
}

test("allows a buy that sits inside every risk limit", () => {
  const result = buy();
  assert.equal(result.allowed, true);
  assert.ok(result.quantity > 0);
  assert.ok(result.checks.every(check => check.passed));
});

test("kill switch is a hard veto on every new entry", () => {
  const result = buy({ policy: { killSwitch: true } });
  assert.equal(result.allowed, false);
  assert.equal(result.quantity, 0);
  assert.equal(result.checks.find(check => check.name === "killSwitch").passed, false);
  assert.match(result.reasons.join(" "), /Kill Switch/);
});

test("kill switch still allows a protective paper sell", () => {
  const ledger = createPaperLedger(policy, { cash: 20, positions: [{ symbol: "SOXL", quantity: 2, averageEntry: 40, lastPrice: 39 }] });
  const result = evaluateRisk({
    decision: { action: "sell", symbol: "SOXL" },
    ledger,
    policy: { ...policy, killSwitch: true },
    quotes: quotes({ SOXL: 39 }),
    clock: { now }
  });
  assert.equal(result.allowed, true);
  assert.equal(result.quantity, 2);
});

test("stale or missing quotes veto new entries", () => {
  const stale = buy({ quotes: { connected: false, stale: true, ageMs: 45_000, snapshot: { quotes: [{ symbol: "SOXL", price: 40, currency: "USD" }] } } });
  assert.equal(stale.allowed, false);
  assert.equal(stale.checks.find(check => check.name === "dataFreshness").passed, false);
  assert.match(stale.reasons.join(" "), /Veri eski veya yok · yeni giriş yok/);
});

test("consecutive losing paper trades pause new entries", () => {
  const losing = createPaperLedger(policy, {
    cash: 100,
    trades: [
      { side: "stop", symbol: "AAA", quantity: 1, price: 9, realizedPnl: -1 },
      { side: "sell", symbol: "BBB", quantity: 1, price: 9, realizedPnl: -1 },
      { side: "sell", symbol: "CCC", quantity: 1, price: 9, realizedPnl: -1 }
    ]
  });
  const blocked = buy({ ledger: losing });
  const allowed = buy({
    ledger: createPaperLedger(policy, {
      cash: 100,
      trades: [
        { side: "sell", symbol: "AAA", quantity: 1, price: 11, realizedPnl: 1 },
        { side: "sell", symbol: "BBB", quantity: 1, price: 9, realizedPnl: -1 }
      ]
    })
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "consecutiveLosses").passed, false);
  assert.match(blocked.reasons.join(" "), /Ardışık zarar freni/);
  assert.equal(allowed.allowed, true);
});

test("risk-off veto stays off by default and blocks only when enabled", () => {
  const open = evaluateRisk({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4 },
    ledger: createPaperLedger(policy),
    policy,
    quotes: quotes(),
    clock: { now, date: "2026-12-21", minute: 600 },
    regime: "risk_off"
  });
  const blocked = evaluateRisk({
    decision: { action: "buy", symbol: "SOXL", stop: 38.8, target: 42.4 },
    ledger: createPaperLedger(policy),
    policy: { ...policy, blockEntriesInRiskOff: true },
    quotes: quotes(),
    clock: { now, date: "2026-12-21", minute: 600 },
    regime: "risk_off"
  });
  assert.equal(open.allowed, true);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "riskOff").passed, false);
  assert.match(blocked.reasons.join(" "), /risk-off/);
});

test("daily loss limit allows a buy under the cap and blocks at the cap", () => {
  const under = buy({ ledger: createPaperLedger(policy, { cash: 100, dailyRealizedLoss: 2.9 }) });
  const over = buy({ ledger: createPaperLedger(policy, { cash: 100, dailyRealizedLoss: 3 }) });
  assert.equal(under.allowed, true);
  assert.equal(over.allowed, false);
  assert.equal(over.checks.find(check => check.name === "dailyLoss").passed, false);
});

test("max open positions allows the first slot and blocks the next", () => {
  const empty = buy({ policy: { maxOpenPositions: 1 } });
  const full = buy({
    policy: { maxOpenPositions: 1 },
    ledger: createPaperLedger(policy, { cash: 60, positions: [{ symbol: "NVDA", quantity: 1, averageEntry: 40, lastPrice: 40 }] }),
    quotes: quotes({ SOXL: 40, NVDA: 40 })
  });
  assert.equal(empty.allowed, true);
  assert.equal(full.allowed, false);
  assert.equal(full.checks.find(check => check.name === "maxOpenPositions").passed, false);
});

test("total exposure limit allows room and blocks an oversized book", () => {
  const allowed = buy({ policy: { maxTotalExposurePercent: 100 } });
  const blocked = buy({
    policy: { maxTotalExposurePercent: 10, maxOpenPositions: 2 },
    ledger: createPaperLedger(policy, { cash: 90, equityPeak: 100, positions: [{ symbol: "NVDA", quantity: 0.2, averageEntry: 40, lastPrice: 40 }] }),
    quotes: quotes({ SOXL: 40, NVDA: 40 }),
    decision: { quantity: 1 }
  });
  assert.equal(allowed.allowed, true);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "maxTotalExposure").passed, false);
});

test("drawdown limit allows a healthy peak and blocks a breached peak", () => {
  const allowed = buy({ ledger: createPaperLedger(policy, { cash: 100, equityPeak: 100 }) });
  const blocked = buy({
    policy: { maxDrawdownPercent: 5 },
    ledger: createPaperLedger(policy, { cash: 90, equityPeak: 100 })
  });
  assert.equal(allowed.allowed, true);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "maxDrawdown").passed, false);
});

test("max trades per day allows remaining budget and blocks the next entry", () => {
  const allowed = buy({ ledger: createPaperLedger(policy, { cash: 100, tradesToday: 4 }) });
  const blocked = buy({ ledger: createPaperLedger(policy, { cash: 100, tradesToday: 5 }) });
  assert.equal(allowed.allowed, true);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "maxTradesPerDay").passed, false);
});

test("allowed symbols list permits listed names and blocks others", () => {
  const allowed = buy({ policy: { allowedSymbols: ["SOXL"] } });
  const blocked = buy({ policy: { allowedSymbols: ["NVDA"] }, quotes: quotes({ SOXL: 40, NVDA: 100 }) });
  assert.equal(allowed.allowed, true);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "allowedSymbol").passed, false);
});

test("explicit oversized quantity fails the order-value check", () => {
  const blocked = buy({ decision: { quantity: 10 }, policy: { maxOrderValue: 50 } });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "maxOrderValue").passed, false);
});

test("insufficient cash vetoes a buy that the order cap would otherwise allow", () => {
  const allowed = buy({ ledger: createPaperLedger(policy, { cash: 100 }) });
  const blocked = buy({
    ledger: createPaperLedger(policy, { cash: 10 }),
    decision: { quantity: 1 }
  });
  assert.equal(allowed.allowed, true);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "cash").passed, false);
});

test("invalid stop vetoes a new entry", () => {
  const blocked = buy({ decision: { stop: 41 } });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.checks.find(check => check.name === "stopLoss").passed, false);
});
