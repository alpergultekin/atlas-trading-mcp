import { getStrategyMode } from "./strategy-modes.mjs";
import { applyCapitalDelta, createPaperLedger, ledgerEquity, publicLedger } from "./paper-ledger.mjs";
import { DEFAULT_RISK_POLICY, EXECUTION_MODES } from "./risk-policy.mjs";

export const PAPER_SLEEVES_FILE = "paper-sleeves.json";
export const MAX_SLEEVES = 4;
export const PRIMARY_SLEEVE_ID = "sleeve-1";

const cents = value => Math.round(value * 100) / 100;

export function defaultSleeveName(index) {
  return `Kova ${index}`;
}

export function nextSleeveId(sleeves = []) {
  const used = new Set((sleeves || []).map(item => item?.id).filter(Boolean));
  for (let index = 1; index <= MAX_SLEEVES + 2; index += 1) {
    const id = `sleeve-${index}`;
    if (!used.has(id)) return id;
  }
  return `sleeve-${Date.now()}`;
}

export function sleeveIndex(id) {
  const match = String(id || "").match(/^sleeve-(\d+)$/);
  return match ? Number(match[1]) : null;
}

export function defaultMaxOrderValue(capital, fallback = DEFAULT_RISK_POLICY.maxOrderValue) {
  const budget = Number(capital);
  if (!(budget > 0)) return fallback;
  return cents(Math.min(budget, Math.max(1, budget)));
}

export function sleevePolicy(policy, sleeve) {
  const capital = Number.isFinite(sleeve?.capital) && sleeve.capital > 0 ? sleeve.capital : policy.capital;
  const maxOrderValue = Number.isFinite(sleeve?.maxOrderValue) && sleeve.maxOrderValue > 0
    ? Math.min(sleeve.maxOrderValue, capital)
    : Math.min(policy.maxOrderValue, capital);
  return { ...policy, capital, maxOrderValue };
}

export function createSleeve({
  id = PRIMARY_SLEEVE_ID,
  name,
  mode = "day",
  running = false,
  capital = DEFAULT_RISK_POLICY.capital,
  maxOrderValue,
  ledger,
  samples = {},
  lastReason = "Bot durdu",
  lastCycleAt = null,
  startedAt = null,
  lastPipeline = null,
  lastSnapshotAt = null,
  executionMode = "paper"
} = {}, policy = DEFAULT_RISK_POLICY) {
  const resolvedMode = getStrategyMode(mode)?.active ? mode : "day";
  const budget = Number.isFinite(Number(capital)) && Number(capital) > 0 ? Number(capital) : policy.capital;
  const orderCap = Number.isFinite(Number(maxOrderValue)) && Number(maxOrderValue) > 0
    ? Math.min(Number(maxOrderValue), budget)
    : defaultMaxOrderValue(budget, policy.maxOrderValue);
  const sleeveLedger = createPaperLedger({ ...policy, capital: budget, maxOrderValue: orderCap }, ledger || {});
  return {
    id: String(id || PRIMARY_SLEEVE_ID),
    name: String(name || defaultSleeveName(sleeveIndex(id) || 1)).slice(0, 40),
    mode: resolvedMode,
    running: Boolean(running),
    capital: cents(budget),
    maxOrderValue: cents(orderCap),
    ledger: sleeveLedger,
    samples: samples && typeof samples === "object" ? samples : {},
    lastReason: String(lastReason || "Bot durdu").slice(0, 180),
    lastCycleAt: typeof lastCycleAt === "string" ? lastCycleAt : null,
    startedAt: typeof startedAt === "string" ? startedAt : null,
    lastPipeline: lastPipeline && typeof lastPipeline === "object" ? lastPipeline : null,
    lastSnapshotAt: typeof lastSnapshotAt === "string" ? lastSnapshotAt : null,
    executionMode: EXECUTION_MODES.includes(executionMode) ? executionMode : "paper"
  };
}

export function migrateSleeves({ saved, ledger, state, policy } = {}) {
  const risk = policy || DEFAULT_RISK_POLICY;
  if (saved && typeof saved === "object" && Array.isArray(saved.sleeves) && saved.sleeves.length) {
    const sleeves = saved.sleeves.slice(0, MAX_SLEEVES).map((item, index) => createSleeve({
      ...item,
      id: item.id || `sleeve-${index + 1}`,
      name: item.name || defaultSleeveName(index + 1),
      ledger: item.ledger || (index === 0 ? ledger : {})
    }, risk));
    const activeSleeveId = sleeves.some(item => item.id === saved.activeSleeveId)
      ? saved.activeSleeveId
      : sleeves[0].id;
    return { schema: "atlas.paper-sleeves.v1", activeSleeveId, sleeves, migrated: false };
  }

  const primary = createSleeve({
    id: PRIMARY_SLEEVE_ID,
    name: defaultSleeveName(1),
    mode: state?.mode || "day",
    running: Boolean(state?.running),
    capital: Number.isFinite(ledger?.capital) ? ledger.capital : risk.capital,
    maxOrderValue: risk.maxOrderValue,
    ledger: ledger || {},
    samples: state?.samples || {},
    lastReason: state?.lastReason || "Bot durdu",
    lastCycleAt: state?.lastCycleAt || null,
    startedAt: state?.startedAt || null,
    lastPipeline: state?.lastPipeline || null,
    lastSnapshotAt: state?.lastSnapshotAt || null
  }, risk);

  return {
    schema: "atlas.paper-sleeves.v1",
    activeSleeveId: PRIMARY_SLEEVE_ID,
    sleeves: [primary],
    migrated: true
  };
}

export function applySleeveCapital(sleeve, targetCapital, policy) {
  const nextCapital = Number(targetCapital);
  if (!Number.isFinite(nextCapital) || nextCapital <= 0) {
    throw new Error("Sermaye pozitif ve sonlu bir sayı olmalıdır");
  }
  const next = { ...sleeve };
  next.ledger = applyCapitalDelta(sleeve.ledger, nextCapital);
  next.capital = cents(nextCapital);
  if (!(next.maxOrderValue > 0) || next.maxOrderValue > next.capital) {
    next.maxOrderValue = cents(Math.min(next.capital, next.maxOrderValue || policy?.maxOrderValue || next.capital));
  }
  return next;
}

export function publicSleeve(sleeve, policy) {
  const risk = sleevePolicy(policy, sleeve);
  const ledger = publicLedger(sleeve.ledger, risk);
  const mode = getStrategyMode(sleeve.mode);
  return {
    id: sleeve.id,
    name: sleeve.name,
    mode: sleeve.mode,
    modeLabel: mode?.label || sleeve.mode,
    running: Boolean(sleeve.running),
    capital: sleeve.capital,
    maxOrderValue: sleeve.maxOrderValue,
    lastReason: sleeve.lastReason,
    lastCycleAt: sleeve.lastCycleAt,
    startedAt: sleeve.startedAt,
    cash: ledger.cash,
    equity: ledger.equity,
    drawdownPercent: ledger.drawdownPercent,
    dailyRealizedLoss: ledger.dailyRealizedLoss,
    positions: ledger.positions,
    trades: ledger.trades,
    positionCount: ledger.positions.length,
    tradeCount: ledger.trades.length,
    pnl: cents(ledger.equity - sleeve.capital),
    ledger,
    pipeline: sleeve.lastPipeline || null,
    executionMode: sleeve.executionMode || "paper",
    execution: "paper",
    liveExecution: "locked"
  };
}

export function combinedSleeveTotals(sleeves = [], policy) {
  const list = Array.isArray(sleeves) ? sleeves : [];
  const totals = list.reduce((acc, sleeve) => {
    const ledger = publicLedger(sleeve.ledger, sleevePolicy(policy, sleeve));
    acc.totalCapital += sleeve.capital || 0;
    acc.totalCash += ledger.cash || 0;
    acc.totalEquity += ledger.equity || 0;
    acc.totalPositions += ledger.positions.length;
    acc.runningCount += sleeve.running ? 1 : 0;
    acc.totalPnl += (ledger.equity || 0) - (sleeve.capital || 0);
    return acc;
  }, {
    totalCapital: 0,
    totalCash: 0,
    totalEquity: 0,
    totalPositions: 0,
    runningCount: 0,
    totalPnl: 0
  });
  return {
    totalCapital: cents(totals.totalCapital),
    totalCash: cents(totals.totalCash),
    totalEquity: cents(totals.totalEquity),
    totalPositions: totals.totalPositions,
    runningCount: totals.runningCount,
    totalPnl: cents(totals.totalPnl),
    sleeveCount: list.length
  };
}

export function persistableSleeves({ activeSleeveId, sleeves }) {
  return {
    schema: "atlas.paper-sleeves.v1",
    activeSleeveId,
    sleeves: (sleeves || []).map(sleeve => ({
      id: sleeve.id,
      name: sleeve.name,
      mode: sleeve.mode,
      running: sleeve.running,
      capital: sleeve.capital,
      maxOrderValue: sleeve.maxOrderValue,
      samples: sleeve.samples,
      lastReason: sleeve.lastReason,
      lastCycleAt: sleeve.lastCycleAt,
      startedAt: sleeve.startedAt,
      lastPipeline: sleeve.lastPipeline,
      lastSnapshotAt: sleeve.lastSnapshotAt,
      executionMode: sleeve.executionMode || "paper",
      ledger: sleeve.ledger
    })),
    updatedAt: new Date().toISOString()
  };
}

export { ledgerEquity };
