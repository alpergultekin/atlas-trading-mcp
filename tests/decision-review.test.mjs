import test from "node:test";
import assert from "node:assert/strict";
import { reviewDecisions } from "../packages/core/decision-review.mjs";

test("counts executed trades, holds, and vetoes by mode and rule", () => {
  const report = reviewDecisions({
    decisions: [
      { time: "2026-12-22T15:00:00.000Z", mode: "momentum", symbol: "AAPL", action: "buy", quantity: 1, price: 100, checks: [{ name: "cash", passed: true }] },
      { time: "2026-12-22T15:01:00.000Z", mode: "momentum", symbol: null, action: "hold", quantity: 0, checks: [] },
      { time: "2026-12-22T15:02:00.000Z", mode: "breakout", symbol: "NVDA", action: "buy", quantity: 0, price: 50, reason: "Veri eski veya yok · yeni giriş yok", checks: [{ name: "dataFreshness", passed: false }] },
      { time: "2026-12-22T15:03:00.000Z", mode: "day", symbol: "SOXL", action: "buy", quantity: 0, price: 40, reason: "Veri eski veya yok · yeni giriş yok", checks: [{ name: "dataFreshness", passed: false }] },
      { time: "2026-12-22T15:04:00.000Z", mode: "day", symbol: "AMD", action: "buy", quantity: 0, price: 20, reason: "Günlük zarar limiti aşıldı", checks: [{ name: "dailyLoss", passed: false }] }
    ],
    ledger: {
      trades: [
        { side: "sell", symbol: "AAPL", realizedPnl: 4, mode: "momentum", price: 104, at: "2026-12-22T16:00:00.000Z" },
        { side: "stop", symbol: "AMD", realizedPnl: -2, mode: "day", price: 18, at: "2026-12-22T16:10:00.000Z" }
      ]
    }
  });
  assert.equal(report.counts.executed, 1);
  assert.equal(report.counts.holds, 1);
  assert.equal(report.counts.vetoed, 3);
  assert.equal(report.byMode.momentum.executed, 1);
  assert.equal(report.byVetoRule.dataFreshness, 2);
  assert.equal(report.byVetoRule.dailyLoss, 1);
  assert.equal(report.topProtectiveRule.rule, "dataFreshness");
  assert.equal(report.bestMode.mode, "momentum");
  assert.equal(report.worstMode.mode, "day");
  assert.ok(report.highlights.some(item => /koruyan filtre/.test(item)));
  assert.equal(report.liveExecution, "locked");
});

test("tracks whether a veto avoided a loss or missed a gain", () => {
  const report = reviewDecisions({
    decisions: [
      { time: "2026-12-22T15:00:00.000Z", mode: "momentum", symbol: "NVDA", action: "buy", quantity: 0, price: 100, checks: [{ name: "dataFreshness", passed: false }] },
      { time: "2026-12-22T15:01:00.000Z", mode: "momentum", symbol: "AAPL", action: "buy", quantity: 0, price: 50, checks: [{ name: "killSwitch", passed: false }] }
    ],
    quotes: { snapshot: { quotes: [{ symbol: "NVDA", price: 92 }, { symbol: "AAPL", price: 55 }] } }
  });
  assert.equal(report.avoidedLosses, 1);
  assert.equal(report.missedGains, 1);
  assert.equal(report.hypotheticals.find(item => item.symbol === "NVDA").outcome, "avoided_loss");
  assert.equal(report.hypotheticals.find(item => item.symbol === "AAPL").outcome, "missed_gain");
  assert.ok(report.highlights.some(item => /zarar önlenmiş/.test(item)));
});

test("counts conviction low-score and position-cap blocks", () => {
  const report = reviewDecisions({
    decisions: [
      { time: "2026-12-23T15:00:00.000Z", mode: "swing", symbol: "NVDA", action: "buy", quantity: 0, price: 80, reason: "Skor eşiği altında (50 < 65)", checks: [{ name: "minConvictionScore", passed: false }] },
      { time: "2026-12-23T15:01:00.000Z", mode: "swing", symbol: "AAPL", action: "buy", quantity: 0, price: 70, reason: "Eşzamanlı pozisyon limiti dolu (1/1)", checks: [{ name: "maxConcurrentPositions", passed: false }] },
      { time: "2026-12-23T15:02:00.000Z", mode: "breakout", symbol: "AMD", action: "hold", quantity: 0, reason: "Conviction filtresi yeni girişi durdurdu", conviction: { passed: false, rejectedReasons: ["AMD · Skor eşiği altında (40 < 65)"] }, checks: [] }
    ]
  });
  assert.equal(report.counts.convictionLowScore, 1);
  assert.equal(report.counts.convictionPositionCap, 1);
  assert.equal(report.convictionBlocks.filterReject, 1);
  assert.ok(report.highlights.some(item => /Conviction filtresi/.test(item)));
});

test("empty logs produce a Turkish summary without throwing", () => {
  const report = reviewDecisions({});
  assert.equal(report.counts.decisions, 0);
  assert.equal(report.topProtectiveRule, null);
  assert.ok(report.highlights.length >= 2);
  assert.match(report.highlights.join(" "), /paper|veto|işlem/i);
});
