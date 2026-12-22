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
    execution: "paper"
  };
}

export async function appendDecision(entry, { directory = getDataDirectory() } = {}) {
  const normalized = normalizeDecisionEntry(entry);
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.appendFile(decisionLogPath(directory), `${JSON.stringify(normalized)}\n`, { mode: 0o600 });
  return normalized;
}

export async function readDecisions({ directory = getDataDirectory(), limit = 100 } = {}) {
  try {
    const raw = await fs.readFile(decisionLogPath(directory), "utf8");
    const lines = raw.split("\n").map(line => line.trim()).filter(Boolean);
    const parsed = [];
    for (const line of lines.slice(-Math.max(1, Math.min(limit, 2000)))) {
      try { parsed.push(normalizeDecisionEntry(JSON.parse(line))); } catch { /* skip malformed historical lines */ }
    }
    return parsed.reverse();
  } catch {
    return [];
  }
}
