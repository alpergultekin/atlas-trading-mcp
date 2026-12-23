import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_RISK_POLICY, loadRiskPolicy, normalizeRiskPolicy, saveRiskPolicy } from "../packages/core/risk-policy.mjs";

test("default risk policy matches the single v0.3.0 source of truth", () => {
  const policy = normalizeRiskPolicy();
  assert.equal(policy.capital, 100);
  assert.equal(policy.maxOrderValue, 100);
  assert.equal(policy.maxDailyLossPercent, 3);
  assert.equal(policy.maxOpenPositions, 1);
  assert.equal(policy.maxTradesPerDay, 5);
  assert.equal(policy.killSwitch, false);
  assert.deepEqual(policy.allowedSymbols, []);
  assert.equal(policy.maxConsecutiveLosses, 3);
  assert.equal(policy.blockEntriesInRiskOff, false);
  assert.equal(policy.minConvictionScore, 65);
  assert.equal(policy.convictionStopLossPct, 14);
  assert.equal(policy.maxConcurrentPositions, 1);
  assert.equal(policy.riskPerTradePct, 1);
  assert.deepEqual(policy.convictionWeights, {
    trend: 20,
    relativeStrength: 20,
    rvol: 15,
    consolidation: 15,
    liquidityVolatility: 10,
    fundamentals: 10,
    newsSocial: 10
  });
  assert.equal(policy.nightlyResearchEnabled, false);
  assert.equal(policy.convictionEnabled, true);
  assert.equal(policy.extendedHoursEnabled, true);
  assert.equal(policy.liveGuardrails.maxLiveOrderValue, 10);
  assert.equal(policy.liveGuardrails.maxLiveOrdersPerDay, 3);
  assert.equal(policy.liveGuardrails.maxSlippagePercent, 0.5);
  assert.equal(policy.liveGuardrails.requireDomCalibration, true);
});

test("rejects invalid risk policy values in Turkish", () => {
  assert.throws(() => normalizeRiskPolicy({ capital: 0 }), /Sermaye/);
  assert.throws(() => normalizeRiskPolicy({ capital: 100, maxOrderValue: 150 }), /Emir üst sınırı/);
  assert.throws(() => normalizeRiskPolicy({ maxDailyLossPercent: 0 }), /Günlük zarar/);
  assert.throws(() => normalizeRiskPolicy({ maxDrawdownPercent: 120 }), /düşüş/);
  assert.throws(() => normalizeRiskPolicy({ maxOpenPositions: 0 }), /açık pozisyon/);
  assert.throws(() => normalizeRiskPolicy({ allowedSymbols: ["bad symbol"] }), /Geçersiz sembol/);
  assert.throws(() => normalizeRiskPolicy({ killSwitch: "yes" }), /Kill Switch/);
  assert.throws(() => normalizeRiskPolicy({ maxConsecutiveLosses: 0 }), /Ardışık zarar/);
  assert.throws(() => normalizeRiskPolicy({ blockEntriesInRiskOff: "yes" }), /Risk-off/);
  assert.throws(() => normalizeRiskPolicy({ minConvictionScore: -1 }), /skor eşiği/);
  assert.throws(() => normalizeRiskPolicy({ maxConcurrentPositions: 11 }), /Maksimum açık pozisyon|açık pozisyon/);
  assert.throws(() => normalizeRiskPolicy({ convictionStopLossPct: 0 }), /stop-loss|Conviction/);
  assert.throws(() => normalizeRiskPolicy({ riskPerTradePct: 0 }), /risk/);
  assert.throws(() => normalizeRiskPolicy({ convictionWeights: { trend: -1 } }), /ağırlık/);
  assert.throws(() => normalizeRiskPolicy({ convictionEnabled: "yes" }), /Conviction katmanı/);
  assert.throws(() => normalizeRiskPolicy({ convictionEnabled: 1 }), /Conviction katmanı/);
  assert.throws(() => normalizeRiskPolicy({ convictionEnabled: "false" }), /Conviction katmanı/);
  assert.throws(() => normalizeRiskPolicy({ extendedHoursEnabled: "yes" }), /Uzatılmış saatler/);
  assert.throws(() => normalizeRiskPolicy({ extendedHoursEnabled: 1 }), /Uzatılmış saatler/);
});

test("convictionEnabled persists and legacy policies default to on", async () => {
  const legacy = normalizeRiskPolicy({
    capital: 100,
    maxOrderValue: 100,
    maxDailyLossPercent: 3,
    stopLossPercent: 3,
    maxOpenPositions: 1
  });
  assert.equal(legacy.convictionEnabled, true);
  assert.equal(normalizeRiskPolicy({ convictionEnabled: false }).convictionEnabled, false);
  assert.equal(normalizeRiskPolicy({ convictionEnabled: false }, { partial: true, current: DEFAULT_RISK_POLICY }).convictionEnabled, false);
  assert.equal(normalizeRiskPolicy({}, { partial: true, current: { ...DEFAULT_RISK_POLICY, convictionEnabled: false } }).convictionEnabled, false);

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-risk-conviction-"));
  const reader = async (name, fallback) => {
    try { return JSON.parse(await fs.readFile(path.join(directory, name), "utf8")); } catch { return fallback; }
  };
  const writer = async (name, value) => {
    await fs.writeFile(path.join(directory, name), JSON.stringify(value));
  };
  const saved = await saveRiskPolicy({ ...DEFAULT_RISK_POLICY, convictionEnabled: false }, writer);
  assert.equal(saved.convictionEnabled, false);
  const loaded = await loadRiskPolicy(reader);
  assert.equal(loaded.convictionEnabled, false);
  await fs.rm(directory, { recursive: true, force: true });
});

test("risk policy persists as the server-side source of truth", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-risk-"));
  const reader = async (name, fallback) => {
    try { return JSON.parse(await fs.readFile(path.join(directory, name), "utf8")); } catch { return fallback; }
  };
  const writer = async (name, value) => {
    await fs.writeFile(path.join(directory, name), JSON.stringify(value));
  };
  const saved = await saveRiskPolicy({ ...DEFAULT_RISK_POLICY, capital: 250, maxOrderValue: 80, allowedSymbols: ["aapl", "NVDA"] }, writer);
  assert.deepEqual(saved.allowedSymbols, ["AAPL", "NVDA"]);
  const loaded = await loadRiskPolicy(reader);
  assert.equal(loaded.capital, 250);
  assert.equal(loaded.maxOrderValue, 80);
  await fs.rm(directory, { recursive: true, force: true });
});
