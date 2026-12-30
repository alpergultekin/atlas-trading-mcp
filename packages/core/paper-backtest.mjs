import { isEquityConvictionMode } from "./conviction-filter.mjs";
import { evaluateProtectiveExits } from "./evaluate-risk.mjs";
import { createPaperExecutor } from "./executors.mjs";
import { isConvictionEnabled, normalizeRiskPolicy, DEFAULT_RISK_POLICY, SYMBOL_PATTERN } from "./risk-policy.mjs";
import {
  createPaperLedger,
  ledgerDrawdownPercent,
  ledgerEquity,
  markLedgerToMarket,
  rollLedgerDay
} from "./paper-ledger.mjs";
import { ledgerEdgeStats, planBuySize } from "./quant-math.mjs";
import { runRiskGate } from "./risk-gate.mjs";
import { runSignalPipeline, signalToDecision } from "./signal-pipeline.mjs";
import { getStrategyMode } from "./modes/index.mjs";
import { INDEX_ETF_SYMBOLS } from "./modes/sector.mjs";
import { marketClock } from "./research-schedule.mjs";

export const PAPER_BACKTEST_FILE = "paper-backtest.json";
export const BACKTEST_ENGINE_PATH = Object.freeze(["runSignalPipeline", "runRiskGate", "PaperExecutor"]);

const WARMUP_BARS = 50;
const MAX_REPLAY_BARS = 180;

function asBars(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.bars)) return value.bars;
  return [];
}

function sliceHistories(dailyBars, endIndexBySymbol) {
  const sliced = {};
  for (const [symbol, bars] of Object.entries(dailyBars || {})) {
    const list = asBars(bars);
    const end = Number.isInteger(endIndexBySymbol[symbol]) ? endIndexBySymbol[symbol] : list.length;
    sliced[symbol] = list.slice(0, Math.max(0, end));
  }
  return sliced;
}

function quotesFromBars(dailyBars, time) {
  const quotes = [];
  for (const [symbol, bars] of Object.entries(dailyBars || {})) {
    const last = asBars(bars).at(-1);
    if (!last || !(last.close > 0)) continue;
    quotes.push({ symbol, price: last.close, currency: "USD", market: "US" });
  }
  const capturedAt = new Date(time).toISOString();
  return {
    connected: true,
    stale: false,
    ageMs: 400,
    snapshot: { capturedAt, quotes }
  };
}

function sessionBarsFromDaily(dailyBars) {
  const session = {};
  for (const [symbol, bars] of Object.entries(dailyBars || {})) {
    session[symbol] = asBars(bars).slice(-8).map(bar => ({
      ...bar,
      time: Number.isFinite(bar.time) ? bar.time : Date.parse(bar.time),
      minute: 600
    }));
  }
  return session;
}

function barDate(bar) {
  const stamp = Number.isFinite(bar?.time) ? bar.time : Date.parse(bar?.time || "");
  if (!Number.isFinite(stamp)) return null;
  return marketClock(new Date(stamp)).date;
}

function quotePrice(quotes, symbol) {
  const list = Array.isArray(quotes?.snapshot?.quotes) ? quotes.snapshot.quotes : [];
  const quote = list.find(item => item?.symbol === symbol && Number.isFinite(item.price) && item.price > 0);
  return quote?.price ?? null;
}

function enrichDecision({ raw, pipeline, policy, mode, dataFresh, quotes }) {
  const decision = raw.action ? { ...raw } : signalToDecision(pipeline.topSignal);
  if (isConvictionEnabled(policy) && decision.action === "buy" && isEquityConvictionMode(mode) && Number.isFinite(pipeline.topSignal?.score)) {
    decision.score = pipeline.topSignal.score;
    if (Number.isFinite(pipeline.topSignal.stopLoss)) decision.stop = pipeline.topSignal.stopLoss;
  }
  if (decision.action === "buy") {
    const sameTop = decision.symbol && decision.symbol === pipeline.topSignal?.symbol;
    decision.metrics = { ...(sameTop ? (pipeline.topSignal?.metrics || {}) : {}), ...(decision.metrics || {}) };
    decision.price = Number.isFinite(decision.price)
      ? decision.price
      : (quotePrice(quotes, decision.symbol) ?? (sameTop ? pipeline.topSignal?.entryPrice : null));
    decision.dataFresh = dataFresh;
  }
  return decision;
}

function emptySummary({ mode, symbol, policy, reason }) {
  const edge = planBuySize({ price: 100, stop: 97, target: 106, ledger: { trades: [] }, policy });
  return {
    schema: "atlas.paper-backtest.v1",
    available: false,
    execution: "paper",
    liveExecution: "locked",
    liveLocked: true,
    educational: true,
    engine: [...BACKTEST_ENGINE_PATH],
    sameEngine: true,
    mode,
    symbol,
    convictionEnabled: isConvictionEnabled(policy),
    bars: 0,
    tradeCount: 0,
    winRate: null,
    expectancy: null,
    maxDrawdownPct: 0,
    profitFactor: null,
    vetoCount: 0,
    holdCount: 0,
    endingEquity: policy.capital,
    edge,
    summary: reason,
    generatedAt: new Date().toISOString()
  };
}

export async function runPaperBacktest({
  mode = "swing",
  symbol = "SPY",
  dailyBars = {},
  policy = DEFAULT_RISK_POLICY,
  engine = {}
} = {}) {
  const risk = normalizeRiskPolicy(policy);
  const requestedSymbol = String(symbol || "SPY").trim().toUpperCase();
  const pipelineFn = engine.runSignalPipeline || runSignalPipeline;
  const gateFn = engine.runRiskGate || runRiskGate;
  const executor = (engine.createPaperExecutor || createPaperExecutor)();

  if (!SYMBOL_PATTERN.test(requestedSymbol)) {
    return emptySummary({ mode, symbol: requestedSymbol, policy: risk, reason: "Sembol geçersiz · paper backtest çalışmadı." });
  }

  if (getStrategyMode(mode)?.id === "monthly_strength") {
    return emptySummary({ mode, symbol: requestedSymbol, policy: risk, reason: "Aylık Güçlü 3 tek sembolle sınanamaz · geçmiş testi: docs/stock-rotation-research.tr.md" });
  }

  if (getStrategyMode(mode)?.id === "trend_club") {
    return emptySummary({ mode, symbol: requestedSymbol, policy: risk, reason: "Trend Kulübü tek sembolle sınanamaz · geçmiş testi: docs/trend-club-research.tr.md" });
  }

  const histories = {};
  for (const [key, value] of Object.entries(dailyBars || {})) {
    histories[String(key).toUpperCase()] = asBars(value);
  }
  const primary = histories[requestedSymbol] || [];
  if (primary.length < WARMUP_BARS + 5) {
    return emptySummary({
      mode,
      symbol: requestedSymbol,
      policy: risk,
      reason: `Yetersiz günlük mum (${primary.length}). Aynı motor backtest için en az ${WARMUP_BARS + 5} bar gerekir. Eğitim amaçlıdır, canlı defter değişmez.`
    });
  }

  const start = Math.max(WARMUP_BARS, primary.length - MAX_REPLAY_BARS);
  let ledger = createPaperLedger(risk);
  let vetoCount = 0;
  let holdCount = 0;
  let peakDrawdown = 0;
  const engineCalls = { pipeline: 0, gate: 0, execute: 0 };

  for (let index = start; index < primary.length; index += 1) {
    const bar = primary[index];
    const time = Number.isFinite(bar.time) ? bar.time : Date.parse(bar.time);
    const date = barDate(bar) || new Date(time).toISOString().slice(0, 10);
    const endIndexBySymbol = {};
    for (const [key, bars] of Object.entries(histories)) {
      const cut = bars.findIndex(item => {
        const itemTime = Number.isFinite(item.time) ? item.time : Date.parse(item.time);
        return Number.isFinite(itemTime) && itemTime > time;
      });
      endIndexBySymbol[key] = cut === -1 ? bars.length : cut;
      if (key === requestedSymbol) endIndexBySymbol[key] = index + 1;
    }
    const sliced = sliceHistories(histories, endIndexBySymbol);
    if (!sliced.SPY && requestedSymbol === "SPY") sliced.SPY = sliced[requestedSymbol];
    const quotes = quotesFromBars(sliced, time);
    const clockNow = marketClock(new Date(time));
    const clock = { ...clockNow, date, minute: 600, now: time, sessionOpen: true, phase: "regular", tradable: true };
    ledger = rollLedgerDay(ledger, { date });
    ledger = markLedgerToMarket(ledger, quotes.snapshot.quotes);

    const exits = evaluateProtectiveExits({ ledger, policy: risk, quotes });
    for (const exit of exits) {
      engineCalls.gate += 1;
      const verdict = await gateFn({ decision: exit, ledger, policy: risk, quotes, clock, regime: "neutral" });
      if (!verdict.allowed) {
        vetoCount += 1;
        continue;
      }
      engineCalls.execute += 1;
      const executed = await executor.execute({
        ledger,
        order: {
          side: exit.reason === "stop" ? "stop" : "sell",
          symbol: exit.symbol,
          quantity: verdict.quantity,
          price: verdict.price,
          reason: exit.reason,
          time: new Date(time).toISOString()
        }
      });
      ledger = executed.ledger ?? executed;
    }

    engineCalls.pipeline += 1;
    const pipeline = await pipelineFn({
      mode,
      quotes,
      sessionBars: sessionBarsFromDaily(sliced),
      dailyBars: sliced,
      positions: ledger.positions,
      policy: risk,
      clock,
      dataFresh: true,
      regime: "neutral",
      dataSource: "backtest-daily"
    });
    const decisions = pipeline.decisions?.length ? pipeline.decisions : [{ action: "hold", symbol: null, reason: "Mod karar üretmedi" }];
    for (const raw of decisions) {
      const decision = enrichDecision({ raw, pipeline, policy: risk, mode, dataFresh: true, quotes });
      engineCalls.gate += 1;
      const verdict = await gateFn({ decision, ledger, policy: risk, quotes, clock, regime: pipeline.regime });
      if (decision.action === "hold" || !verdict.allowed) {
        if (!verdict.allowed && decision.action === "buy") vetoCount += 1;
        else holdCount += 1;
        continue;
      }
      engineCalls.execute += 1;
      const executed = await executor.execute({
        ledger,
        order: {
          side: decision.action,
          symbol: decision.symbol,
          quantity: verdict.quantity,
          price: verdict.price,
          stop: decision.stop ?? verdict.stop,
          target: decision.target,
          reason: decision.reason,
          time: new Date(time).toISOString()
        }
      });
      ledger = executed.ledger ?? executed;
    }
    peakDrawdown = Math.max(peakDrawdown, ledgerDrawdownPercent(ledger));
  }

  if (ledger.positions.length) {
    const lastQuotes = quotesFromBars(sliceHistories(histories, Object.fromEntries(Object.entries(histories).map(([key, bars]) => [key, bars.length]))), primary.at(-1).time);
    ledger = markLedgerToMarket(ledger, lastQuotes.snapshot.quotes);
  }

  const stats = ledgerEdgeStats(ledger);
  const edge = planBuySize({
    price: primary.at(-1).close,
    stop: primary.at(-1).close * (1 - risk.convictionStopLossPct / 100),
    target: primary.at(-1).close * (1 + risk.convictionStopLossPct / 100),
    ledger,
    policy: risk
  });
  const winRatePct = Number.isFinite(stats.winRate) ? `%${(stats.winRate * 100).toFixed(0)}` : "—";
  const summary = stats.tradeCount
    ? `Eğitim backtest · ${mode} / ${requestedSymbol}: ${stats.tradeCount} kapanış, kazanma ${winRatePct}, beklenen değer ${stats.expectancy ?? "—"}, azami düşüş %${peakDrawdown.toFixed(2)}, veto ${vetoCount}. Aynı motor: tarama → risk kapısı → PaperExecutor. Canlı defter değişmedi.`
    : `Eğitim backtest · ${mode} / ${requestedSymbol}: kapanan işlem yok, veto ${vetoCount}, bekle ${holdCount}. Aynı motor kullanıldı. Canlı defter değişmedi.`;

  return {
    schema: "atlas.paper-backtest.v1",
    available: true,
    execution: "paper",
    liveExecution: "locked",
    liveLocked: true,
    educational: true,
    engine: [...BACKTEST_ENGINE_PATH],
    sameEngine: true,
    engineCalls,
    mode,
    symbol: requestedSymbol,
    convictionEnabled: isConvictionEnabled(risk),
    bars: primary.length,
    replayedBars: primary.length - start,
    tradeCount: stats.tradeCount,
    winRate: stats.winRate,
    expectancy: stats.expectancy,
    maxDrawdownPct: Math.round(peakDrawdown * 100) / 100,
    profitFactor: stats.profitFactor,
    vetoCount,
    holdCount,
    endingEquity: ledgerEquity(ledger),
    edge,
    summary,
    generatedAt: new Date().toISOString()
  };
}

export function backtestUniverse(symbol) {
  const requested = String(symbol || "SPY").trim().toUpperCase();
  return [...new Set([requested, "SPY", "QQQ", ...INDEX_ETF_SYMBOLS])];
}
