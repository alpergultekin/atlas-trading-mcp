import { applyConvictionFilter, bypassedConvictionSummary, convictionStopPrice, isEquityConvictionMode, publicConvictionSummary } from "./conviction-filter.mjs";
import { usdQuotes, visibleSymbols } from "./modes/contract.mjs";
import { resolveActiveMode } from "./modes/index.mjs";
import { isConvictionEnabled } from "./risk-policy.mjs";
import { screenCandidates } from "./stock-screener.mjs";

export const MODE_SIGNALS_FILE = "mode-signals.json";

function quoteMap(quotes) {
  return new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
}

function historiesForScreen({ dailyBars = {}, sessionBars = {}, symbols = [] }) {
  const histories = {};
  for (const symbol of symbols) {
    const daily = Array.isArray(dailyBars[symbol]) ? dailyBars[symbol] : [];
    const session = Array.isArray(sessionBars[symbol]) ? sessionBars[symbol] : [];
    histories[symbol] = daily.length >= 20 ? daily : session;
  }
  for (const symbol of ["SPY", "QQQ"]) {
    if (!histories[symbol] && Array.isArray(dailyBars[symbol])) histories[symbol] = dailyBars[symbol];
  }
  return histories;
}

function confidenceFromScore(score) {
  if (!Number.isFinite(score)) return 0.35;
  return Math.max(0.1, Math.min(0.95, Math.round((score / 100) * 100) / 100));
}

export function normalizeSignal({
  symbol = null,
  mode,
  side = "hold",
  score = 0,
  confidence,
  entryPrice = null,
  stopLoss = null,
  takeProfit = null,
  regime = "neutral",
  rationale = "Bekle",
  metrics = {}
} = {}) {
  const action = ["buy", "sell", "hold"].includes(side) ? side : "hold";
  return {
    symbol: typeof symbol === "string" ? symbol : null,
    mode,
    side: action,
    score: Number.isFinite(score) ? score : 0,
    confidence: Number.isFinite(confidence) ? confidence : confidenceFromScore(score),
    entryPrice: Number.isFinite(entryPrice) ? entryPrice : null,
    stopLoss: Number.isFinite(stopLoss) ? stopLoss : null,
    takeProfit: Number.isFinite(takeProfit) ? takeProfit : null,
    regime: regime || "neutral",
    rationale: String(rationale || "Bekle").slice(0, 300),
    metrics: metrics && typeof metrics === "object" ? metrics : {}
  };
}

export function signalToDecision(signal) {
  return {
    action: signal?.side || "hold",
    symbol: signal?.symbol || null,
    stop: signal?.stopLoss ?? null,
    target: signal?.takeProfit ?? null,
    price: signal?.entryPrice ?? null,
    reason: signal?.rationale || "Bekle"
  };
}

export function runSignalPipeline({
  mode: modeId = "day",
  quotes,
  sessionBars = {},
  dailyBars = {},
  positions = [],
  policy,
  clock,
  dataFresh = false,
  regime = "neutral",
  dataSource = "none",
  funnel = null
} = {}) {
  const mode = resolveActiveMode(modeId);
  const symbols = visibleSymbols(quotes, policy);
  const histories = historiesForScreen({ dailyBars, sessionBars, symbols });
  const screened = screenCandidates({
    symbols: [...new Set([...symbols, ...Object.keys(dailyBars || {})])].slice(0, 40),
    histories,
    quotes: usdQuotes(quotes),
    dataFresh
  });
  const funnelBySymbol = new Map((funnel?.candidates || []).map(item => [item.symbol, item]));
  const mergedCandidates = screened.candidates.map(item => {
    const hot = funnelBySymbol.get(item.symbol);
    if (!hot) return item;
    return {
      ...item,
      score: Number.isFinite(hot.score) ? hot.score : item.score,
      reasons: Array.isArray(hot.reasons) && hot.reasons.length ? hot.reasons : item.reasons,
      neden: hot.neden || hot.reasons?.[0] || item.reasons?.[0] || null,
      sourceTag: hot.sourceTag || null,
      inPortfolio: hot.inPortfolio === true
    };
  }).sort((a, b) => Number(b.inPortfolio) - Number(a.inPortfolio) || b.score - a.score || a.symbol.localeCompare(b.symbol));
  screened.candidates = mergedCandidates;
  const activeRegime = screened.regime || regime || "neutral";
  const convictionOn = isConvictionEnabled(policy);
  const conviction = convictionOn
    ? applyConvictionFilter({
      candidates: screened.candidates,
      histories,
      dataFresh,
      regime: activeRegime,
      policy,
      positions,
      mode: mode.id
    })
    : bypassedConvictionSummary({ policy, openPositions: Array.isArray(positions) ? positions.length : 0 });
  const rawDecisions = mode.decide({
    bars: sessionBars,
    dailyBars,
    quotes,
    positions,
    policy,
    clock,
    candidates: screened.candidates,
    regime: activeRegime,
    plan: funnel?.plan
  }) || [];
  const quotesBySymbolForStops = quoteMap(quotes);
  const gatedDecisions = convictionOn
    ? rawDecisions.map(decision => {
      if (!isEquityConvictionMode(mode.id) || decision?.action !== "buy") return decision;
      const selected = conviction.selectedSymbols || [];
      if (selected.includes(decision.symbol)) {
        const evaluated = (conviction.evaluated || []).find(item => item.symbol === decision.symbol);
        const screenedCandidate = screened.candidates.find(item => item.symbol === decision.symbol);
        const quote = quotesBySymbolForStops.get(decision.symbol);
        const price = Number.isFinite(decision.price)
          ? decision.price
          : (quote?.price ?? screenedCandidate?.metrics?.price ?? null);
        const stop = convictionStopPrice({
          price,
          policy,
          atrStop: decision.stop
        });
        return {
          ...decision,
          price: Number.isFinite(price) ? price : decision.price,
          stop: Number.isFinite(stop) ? stop : decision.stop,
          score: evaluated?.score
        };
      }
      return {
        action: "hold",
        symbol: decision.symbol || conviction.selectedSymbol || null,
        stop: null,
        target: null,
        reason: conviction.rejectedReasons[0] || conviction.verdict || "Conviction filtresi yeni girişi durdurdu"
      };
    })
    : rawDecisions;
  const decisions = gatedDecisions.length ? gatedDecisions : rawDecisions;
  const primary = decisions[0] || { action: "hold", symbol: null, reason: "Mod karar üretmedi" };
  const quotesBySymbol = quoteMap(quotes);
  const candidate = screened.candidates.find(item => item.symbol === primary.symbol)
    || screened.candidates.find(item => item.symbol === conviction.selectedSymbol)
    || screened.candidates[0]
    || null;
  const quote = primary.symbol ? quotesBySymbol.get(primary.symbol) : null;
  const entryPrice = Number.isFinite(primary.price) ? primary.price : (quote?.price ?? candidate?.metrics?.price ?? null);
  const evaluatedPrimary = (conviction.evaluated || []).find(item => item.symbol === primary.symbol) || null;
  const independentScore = candidate?.score ?? (primary.action === "buy" ? 60 : 0);
  const convictionScore = Number.isFinite(primary.score)
    ? primary.score
    : (Number.isFinite(evaluatedPrimary?.score) ? evaluatedPrimary.score : independentScore);
  const topSignal = normalizeSignal({
    symbol: primary.symbol,
    mode: mode.id,
    side: primary.action,
    score: convictionOn && isEquityConvictionMode(mode.id) ? convictionScore : independentScore,
    entryPrice,
    stopLoss: primary.stop,
    takeProfit: primary.target,
    regime: activeRegime,
    rationale: primary.reason,
    metrics: {
      ...(candidate?.metrics || {}),
      stage: candidate?.stage || null,
      screenedCount: screened.candidates.length,
      convictionEnabled: convictionOn,
      convictionPassed: convictionOn ? conviction.passed : true,
      convictionScore: convictionOn ? (evaluatedPrimary?.score ?? conviction.selectedScore ?? null) : null,
      convictionWarnings: conviction.warnings || []
    }
  });

  return {
    generatedAt: new Date().toISOString(),
    execution: "paper",
    liveExecution: "locked",
    mode: mode.id,
    modeLabel: mode.label,
    regime: activeRegime,
    regimeDetail: screened.regimeDetail,
    screenedCount: screened.candidates.length,
    broadUniverseCount: funnel?.broadUniverseCount ?? screened.candidates.length,
    shortlistCount: funnel?.shortlistCount ?? screened.candidates.length,
    portfolioPriorityCount: funnel?.portfolioPriorityCount ?? screened.candidates.filter(item => item.inPortfolio).length,
    funnelSummary: funnel?.funnelSummary || null,
    filteredPriority: funnel?.filteredPriority || [],
    scanReason: screened.candidates.length
      ? null
      : (dataSource === "yahoo-extended"
        ? "Yahoo tarama evreninde uygun USD sembol yok · tarama yapılmadı"
        : "Görünür USD hisse yok · tarama yapılmadı"),
    dataSource,
    candidates: screened.candidates.slice(0, 15).map(item => ({
      symbol: item.symbol,
      score: item.score,
      stage: item.stage,
      reasons: item.reasons,
      neden: item.neden || item.reasons?.[0] || null,
      sourceTag: item.sourceTag || null,
      inPortfolio: item.inPortfolio === true
    })),
    conviction: convictionOn
      ? publicConvictionSummary({ ...conviction, enabled: true }, { policy, openPositions: Array.isArray(positions) ? positions.length : 0 })
      : bypassedConvictionSummary({ policy, openPositions: Array.isArray(positions) ? positions.length : 0 }),
    signals: [topSignal],
    topSignal,
    decisions
  };
}
