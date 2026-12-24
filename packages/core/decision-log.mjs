import fs from "node:fs/promises";
import path from "node:path";
import { getDataDirectory } from "./storage-path.mjs";

export const DECISION_LOG_FILE = "decision-log.jsonl";

export function decisionLogPath(directory = getDataDirectory()) {
  return path.join(directory, DECISION_LOG_FILE);
}

export function normalizeDecisionEntry(entry = {}) {
  const checks = Array.isArray(entry.checks) ? entry.checks.map(check => ({
    name: String(check?.name || "unknown"),
    passed: Boolean(check?.passed)
  })) : [];
  return {
    time: typeof entry.time === "string" ? entry.time : new Date().toISOString(),
    mode: typeof entry.mode === "string" ? entry.mode : null,
    symbol: typeof entry.symbol === "string" ? entry.symbol : null,
    action: ["buy", "sell", "hold"].includes(entry.action) ? entry.action : "hold",
    reason: String(entry.reason || "").slice(0, 300),
    price: Number.isFinite(entry.price) ? entry.price : null,
    quantity: Number.isFinite(entry.quantity) ? entry.quantity : 0,
    checks,
    dataAgeMs: Number.isFinite(entry.dataAgeMs) ? entry.dataAgeMs : null,
    dataSource: ["atlas-live", "alpaca-iex", "yahoo-extended", "none"].includes(entry.dataSource) ? entry.dataSource : null,
    sessionPhase: typeof entry.sessionPhase === "string" ? entry.sessionPhase : null,
    execution: "paper",
    regime: typeof entry.regime === "string" ? entry.regime : null,
    signal: entry.signal && typeof entry.signal === "object" ? entry.signal : null,
    riskGate: entry.riskGate && typeof entry.riskGate === "object" ? {
      allowed: Boolean(entry.riskGate.allowed),
      decision: ["allow", "veto", "hold"].includes(entry.riskGate.decision) ? entry.riskGate.decision : (entry.riskGate.allowed ? "allow" : "veto"),
      vetoReasons: Array.isArray(entry.riskGate.vetoReasons) ? entry.riskGate.vetoReasons.map(item => String(item).slice(0, 180)) : [],
      checks: Array.isArray(entry.riskGate.checks) ? entry.riskGate.checks.map(check => ({
        name: String(check?.name || "unknown"),
        passed: Boolean(check?.passed),
        detail: String(check?.detail || "")
      })) : [],
      neden: typeof entry.riskGate.neden === "string" ? entry.riskGate.neden.slice(0, 220) : null
    } : null,
    sleeveId: typeof entry.sleeveId === "string" ? entry.sleeveId : null,
    conviction: entry.conviction && typeof entry.conviction === "object" ? {
      enabled: entry.conviction.enabled !== false,
      minConvictionScore: Number.isFinite(entry.conviction.minConvictionScore) ? entry.conviction.minConvictionScore : null,
      passedFilters: Number.isFinite(entry.conviction.passedFilters) ? entry.conviction.passedFilters : null,
      passedCount: Number.isFinite(entry.conviction.passedCount) ? entry.conviction.passedCount : null,
      openPositions: Number.isFinite(entry.conviction.openPositions) ? entry.conviction.openPositions : null,
      maxConcurrentPositions: Number.isFinite(entry.conviction.maxConcurrentPositions) ? entry.conviction.maxConcurrentPositions : null,
      selectedSymbol: typeof entry.conviction.selectedSymbol === "string" ? entry.conviction.selectedSymbol : null,
      passed: Boolean(entry.conviction.passed),
      rejectedReasons: Array.isArray(entry.conviction.rejectedReasons) ? entry.conviction.rejectedReasons.map(item => String(item).slice(0, 180)) : [],
      checks: Array.isArray(entry.conviction.checks) ? entry.conviction.checks.map(check => ({
        id: String(check?.id || check?.name || "unknown"),
        label: String(check?.label || check?.name || "kontrol"),
        passed: Boolean(check?.passed),
        detail: String(check?.detail || "")
      })) : []
    } : null
  };
}

export async function appendDecision(entry, { directory = getDataDirectory() } = {}) {
  const normalized = normalizeDecisionEntry(entry);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.appendFile(decisionLogPath(directory), `${JSON.stringify(normalized)}\n`, { mode: 0o600 });
  return normalized;
}

export async function readDecisions({ directory = getDataDirectory(), limit = 100, sleeveId = null } = {}) {
  try {
    const raw = await fs.readFile(decisionLogPath(directory), "utf8");
    const lines = raw.split("\n").map(line => line.trim()).filter(Boolean);
    const parsed = [];
    const window = sleeveId ? lines : lines.slice(-Math.max(1, Math.min(limit, 2000)));
    for (const line of window) {
      try { parsed.push(normalizeDecisionEntry(JSON.parse(line))); } catch { /* skip malformed historical lines */ }
    }
    const filtered = sleeveId
      ? parsed.filter(entry => !entry.sleeveId || entry.sleeveId === sleeveId || (sleeveId === "sleeve-1" && !entry.sleeveId))
      : parsed;
    return filtered.slice(-Math.max(1, Math.min(limit, 2000))).reverse();
  } catch {
    return [];
  }
}
