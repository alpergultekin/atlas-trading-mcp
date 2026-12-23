import { atlasObservations, extendedAtlasBars, regularAtlasBars } from "./atlas-observations.mjs";
import { appendDecision, readDecisions } from "./decision-log.mjs";
import { evaluateProtectiveExits } from "./evaluate-risk.mjs";
import { describeExecutors, resolveExecutor } from "./executors.mjs";
import { preserveLegacyPaperFiles } from "./legacy-paper.mjs";
import { getStrategyMode, listPriorityModes, listStrategyModes, resolveActiveMode } from "./strategy-modes.mjs";
import { mergeBars, quotesToSampleBars } from "./modes/samples.mjs";
import { usdQuotes } from "./modes/contract.mjs";
import { bypassedConvictionSummary, isEquityConvictionMode, publicConvictionSummary } from "./conviction-filter.mjs";
import { MODE_SIGNALS_FILE, runSignalPipeline, signalToDecision } from "./signal-pipeline.mjs";
import { runRiskGate } from "./risk-gate.mjs";
import {
  applyCapitalDelta,
  closeLedgerPosition,
  createPaperLedger,
  ledgerDrawdownPercent,
  markLedgerToMarket,
  PAPER_LEDGER_FILE,
  publicLedger,
  recordLedgerSession,
  rollLedgerDay
} from "./paper-ledger.mjs";
import { evaluatePaperQualification, DEFAULT_QUALIFICATION } from "./paper-qualification.mjs";
import { marketClock, marketPhase, marketSession, readResearchFile, writeResearchFile } from "./research-schedule.mjs";
import { DEFAULT_RISK_POLICY, isConvictionEnabled, isExtendedHoursEnabled, loadRiskPolicy, publicRiskPolicy, saveRiskPolicy, normalizeRiskPolicy } from "./risk-policy.mjs";
import { loadDailyBars, loadExtendedHoursMarket } from "./market-history.mjs";
import { backtestUniverse, PAPER_BACKTEST_FILE, runPaperBacktest } from "./paper-backtest.mjs";
import { classifyMarketRegime } from "./stock-screener.mjs";
import { getDataDirectory } from "./storage-path.mjs";
import { buildPostmortem } from "./postmortem-service.mjs";
import { ATLAS_QUOTE_MAX_AGE_MS } from "./snapshot-status.mjs";
import {
  createBroadScreener,
  usSymbolsFromPortfolio,
  usSymbolsFromQuotes
} from "./broad-screener.mjs";
import { uniqueUsSymbols } from "./us-universe.mjs";

const BOT_STATE_FILE = "bot-state.json";
const MAX_SAMPLES = 80;

function defaultState() {
  return {
    running: false,
    mode: "day",
    executor: "paper",
    samples: {},
    lastSnapshotAt: null,
    lastCycleAt: null,
    lastReason: "Bot durdu",
    startedAt: null,
    lastPipeline: null
  };
}

function loadChartBars(archive, symbols, now, { extendedHours = false } = {}) {
  const bars = {};
  for (const symbol of symbols) {
    try {
      const observations = atlasObservations(archive, symbol, now);
      const selected = extendedHours ? extendedAtlasBars(observations, 5, now) : regularAtlasBars(observations, 5, now);
      if (selected.length) {
        bars[symbol] = selected.map(bar => ({
          ...bar,
          minute: Number.isFinite(bar.minute) ? bar.minute : marketClock(new Date(bar.time)).minute
        }));
      }
    } catch {
      // Chart history is optional; quote samples remain the fallback.
    }
  }
  return bars;
}

function atlasQuotesFresh(quotes) {
  if (!quotes || quotes.connected !== true || quotes.stale === true) return false;
  if (Number.isFinite(quotes.ageMs) && quotes.ageMs > ATLAS_QUOTE_MAX_AGE_MS) return false;
  return usdQuotes(quotes).length > 0;
}

function atlasFallbackReason(atlasQuotes, dataSource) {
  if (dataSource === "atlas-live") return null;
  const ageMs = Number.isFinite(atlasQuotes?.ageMs) ? atlasQuotes.ageMs : null;
  const ageSec = ageMs == null ? null : Math.max(0, Math.round(ageMs / 1000));
  if (atlasQuotes?.stale === true || (ageMs != null && ageMs > ATLAS_QUOTE_MAX_AGE_MS)) {
    return ageSec == null
      ? "Atlas kotasyonu taze değil · Atlas sekmesi veri göndermeyi durdurmuş olabilir"
      : `Atlas kotasyonu ${ageSec} sn önce güncellendi · Atlas sekmesi veri göndermeyi durdurmuş olabilir`;
  }
  if (!atlasQuotes || atlasQuotes.connected !== true) {
    return "Atlas bağlı değil · görünür kotasyon gelmedi";
  }
  return "Atlas kotasyonu kullanılamadı";
}

function dataSourceLabel(source) {
  if (source === "atlas-live") return "Atlas Canlı";
  if (source === "yahoo-extended") return "Yahoo 24/5";
  return "Veri yok";
}

function emptyQuotes() {
  return { connected: false, stale: true, ageMs: null, snapshot: null, dataSource: "none" };
}

export function createBotService({
  enabledTimer = false,
  loadQuotes = async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
  reader = readResearchFile,
  writer = writeResearchFile,
  directory = getDataDirectory(),
  intervalMs = 10_000,
  nowFn = () => Date.now(),
  loadBars = loadDailyBars,
  loadIntraday,
  loadPortfolio
} = {}) {
  let policy = { ...DEFAULT_RISK_POLICY, allowedSymbols: [] };
  let ledger = createPaperLedger(policy);
  let state = defaultState();
  let qualificationThresholds = { ...DEFAULT_QUALIFICATION };
  let runningCycle = false;
  let ready = null;
  let lastRegime = { regime: "neutral", at: 0 };
  let lastPipeline = null;
  let lastDataSource = "none";
  let lastSessionPhase = "closed";
  const screener = createBroadScreener({ loadBars, nowFn });
  const readPortfolio = typeof loadPortfolio === "function"
    ? loadPortfolio
    : async () => {
      const snapshot = await reader("latest-atlas-snapshot.json", null);
      return snapshot ? { connected: true, snapshot } : { connected: false, snapshot: null };
    };
  let lastAtlasQuotes = null;
  let lastFallbackReason = null;

  const persist = async () => {
    await writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...policy, updatedAt: new Date(nowFn()).toISOString() });
    await writer(PAPER_LEDGER_FILE, ledger);
    await writer(BOT_STATE_FILE, state);
    await writer("paper-qualification.json", qualificationThresholds);
  };

  ready = (async () => {
    await preserveLegacyPaperFiles({ directory });
    policy = await loadRiskPolicy(reader);
    ledger = createPaperLedger(policy, await reader(PAPER_LEDGER_FILE, {}));
    const savedState = await reader(BOT_STATE_FILE, null);
    if (savedState && typeof savedState === "object") {
      state = { ...defaultState(), ...savedState, samples: savedState.samples && typeof savedState.samples === "object" ? savedState.samples : {} };
      if (!getStrategyMode(state.mode)?.active) state.mode = "day";
      state.executor = "paper";
      lastPipeline = savedState.lastPipeline && typeof savedState.lastPipeline === "object" ? savedState.lastPipeline : null;
    }
    const savedThresholds = await reader("paper-qualification.json", null);
    if (savedThresholds) {
      try { qualificationThresholds = { ...DEFAULT_QUALIFICATION, ...savedThresholds }; } catch { /* keep defaults */ }
    }
    if (!(await reader(PAPER_LEDGER_FILE, null))) await writer(PAPER_LEDGER_FILE, ledger);
    if (!(await reader("risk-policy.json", null))) await writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...policy });
    const emptyLedger = ledger.trades.length === 0 && ledger.positions.length === 0;
    if (policy.capital !== ledger.capital && (emptyLedger || policy.capital > ledger.capital)) {
      ledger = applyCapitalDelta(ledger, policy.capital);
      await persist();
    }
  })();

  async function log(entry) {
    return appendDecision({
      ...entry,
      mode: entry.mode || state.mode,
      regime: entry.regime || lastRegime.regime || "neutral",
      execution: "paper"
    }, { directory });
  }

  async function persistPipeline(pipeline) {
    lastPipeline = pipeline;
    state.lastPipeline = pipeline;
    await writer(MODE_SIGNALS_FILE, { schema: "atlas.mode-signals.v1", ...pipeline });
  }

  async function loadDailyHistories(symbols) {
    const local = await reader("daily-history.json", {});
    const histories = {};
    const needed = uniqueUsSymbols([...(symbols || []), "SPY", "QQQ"]);
    const limit = 5;
    let index = 0;
    async function worker() {
      while (index < needed.length) {
        const current = index;
        index += 1;
        const symbol = needed[current];
        const saved = Array.isArray(local?.[symbol]) ? local[symbol] : local?.[symbol]?.bars;
        if (Array.isArray(saved) && saved.length) {
          histories[symbol] = saved;
          continue;
        }
        try {
          const pending = Promise.resolve(loadBars(symbol, "US"));
          const timeout = new Promise(resolve => setTimeout(() => resolve([]), 1500));
          histories[symbol] = (await Promise.race([pending, timeout])) || [];
        } catch {
          histories[symbol] = [];
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, needed.length) || 0 }, () => worker()));
    return histories;
  }

  async function loadLiveQuotesFor(symbols, atlasQuotes, now) {
    const wanted = uniqueUsSymbols(symbols);
    const atlasFresh = atlasQuotesFresh(atlasQuotes);
    const atlasWanted = atlasFresh
      ? usdQuotes(atlasQuotes).filter(quote => wanted.includes(quote.symbol))
      : [];
    const have = new Set(atlasWanted.map(quote => quote.symbol));
    const missing = wanted.filter(symbol => !have.has(symbol));
    let yahoo = null;
    if (wanted.length && (!atlasFresh || missing.length)) {
      yahoo = await loadExtendedHoursMarket(atlasFresh ? missing : wanted, {
        now,
        ...(typeof loadIntraday === "function" ? { loadIntraday } : {})
      });
    }
    const yahooQuotes = yahoo?.connected && Array.isArray(yahoo.quotes) ? yahoo.quotes : [];
    if (atlasFresh && atlasWanted.length) {
      const merged = [...atlasWanted];
      for (const quote of yahooQuotes) {
        if (!have.has(quote.symbol)) merged.push(quote);
      }
      const capturedAt = atlasQuotes.snapshot?.capturedAt || yahoo?.capturedAt || new Date(now).toISOString();
      return {
        quotes: {
          ...atlasQuotes,
          connected: true,
          stale: false,
          dataSource: "atlas-live",
          maxAgeMs: ATLAS_QUOTE_MAX_AGE_MS,
          snapshot: {
            ...(atlasQuotes.snapshot || {}),
            capturedAt,
            quotes: merged
          }
        },
        dataSource: "atlas-live",
        dataFresh: true,
        sessionBarsFromYahoo: yahoo?.bars || {}
      };
    }
    if (yahoo?.connected && yahooQuotes.length) {
      return {
        quotes: {
          connected: true,
          stale: yahoo.stale === true,
          ageMs: yahoo.ageMs,
          dataSource: "yahoo-extended",
          maxAgeMs: yahoo.maxAgeMs,
          snapshot: yahoo.snapshot
        },
        dataSource: "yahoo-extended",
        dataFresh: yahoo.stale !== true,
        sessionBarsFromYahoo: yahoo.bars || {}
      };
    }
    return {
      quotes: emptyQuotes(),
      dataSource: "none",
      dataFresh: false,
      sessionBarsFromYahoo: {}
    };
  }

  function rememberSamples(quotes, capturedAt) {
    for (const quote of usdQuotes(quotes)) {
      const list = state.samples[quote.symbol] ||= [];
      if (!list.length || list.at(-1).at !== capturedAt) list.push({ at: capturedAt, price: quote.price });
      state.samples[quote.symbol] = list.slice(-MAX_SAMPLES);
    }
  }

  async function cycle({ force = false } = {}) {
    await ready;
    if ((!state.running && !force) || runningCycle) return statusSync();
    runningCycle = true;
    const now = nowFn();
    const time = new Date(now).toISOString();
    try {
      const atlasQuotes = await loadQuotes();
      const phaseInfo = marketPhase(new Date(now));
      const clockNow = marketClock(new Date(now));
      const session = marketSession(clockNow.date);
      const extendedHours = isExtendedHoursEnabled(policy);
      const clock = {
        ...clockNow,
        early: session.early,
        now,
        sessionOpen: session.open,
        phase: phaseInfo.phase,
        phaseLabel: phaseInfo.phaseLabel,
        tradable: phaseInfo.tradable,
        weekday: phaseInfo.weekday,
        extendedHoursEnabled: extendedHours
      };
      lastSessionPhase = phaseInfo.phase;
      ledger = rollLedgerDay(ledger, clockNow);
      if (session.open && clockNow.minute >= 570) ledger = recordLedgerSession(ledger, clockNow.date);

      let portfolioSnapshot = { connected: false, snapshot: null };
      try { portfolioSnapshot = await readPortfolio(); } catch { portfolioSnapshot = { connected: false, snapshot: null }; }
      const portfolioSymbols = usSymbolsFromPortfolio(portfolioSnapshot?.snapshot || portfolioSnapshot);
      const watchlistSymbols = usSymbolsFromQuotes(atlasQuotes);
      const localHistory = await reader("daily-history.json", {});
      let funnel;
      try {
        funnel = await screener.screen({
          mode: state.mode,
          portfolioSymbols,
          watchlistSymbols,
          openPositions: ledger.positions,
          allowedSymbols: policy.allowedSymbols,
          localHistories: localHistory,
          regime: lastRegime.regime || "neutral"
        });
      } catch {
        funnel = {
          broadUniverseCount: 0,
          screenedCount: 0,
          shortlistCount: 0,
          portfolioPriorityCount: 0,
          funnelSummary: null,
          filteredPriority: [],
          candidates: [],
          shortlist: []
        };
      }
      const liveSymbols = uniqueUsSymbols([
        ...(funnel.shortlist || []),
        ...ledger.positions.map(position => position.symbol)
      ]);

      const live = await loadLiveQuotesFor(liveSymbols, atlasQuotes, now);
      let quotes = live.quotes;
      let dataSource = live.dataSource;
      let dataFresh = live.dataFresh;
      let sessionBarsFromYahoo = live.sessionBarsFromYahoo;
      lastDataSource = dataSource;
      lastAtlasQuotes = atlasQuotes;
      lastFallbackReason = atlasFallbackReason(atlasQuotes, dataSource);
      const dataAgeMs = Number.isFinite(quotes?.ageMs) ? quotes.ageMs : null;
      if (dataSource === "none") {
        ledger.dataGaps += 1;
        ledger.blockedEntriesOnStaleData += 1;
        state.lastReason = "Veri eski · yeni giriş yok";
        state.lastCycleAt = time;
        const staleGate = {
          allowed: false,
          decision: "veto",
          vetoReasons: ["Veri eski veya yok · yeni giriş yok"],
          checks: [{ name: "dataFreshness", passed: false, detail: "Atlas ve Yahoo kotasyonu taze değil" }],
          neden: "Veto: veri eski veya yok · yeni giriş yok"
        };
        const staleConviction = isConvictionEnabled(policy)
          ? publicConvictionSummary({
            enabled: true,
            passed: false,
            passedFilters: 0,
            minConvictionScore: policy.minConvictionScore,
            maxConcurrentPositions: policy.maxConcurrentPositions,
            openPositions: ledger.positions.length,
            selectedSymbol: null,
            checks: [{ id: "data", label: "Veri ve geçmiş yeterliliği", passed: false, detail: "Atlas ve Yahoo kotasyonu taze değil" }],
            rejectedReasons: ["Veri eski veya yok · yeni giriş yok"],
            verdict: "Veri eski veya yok · yeni giriş yok"
          }, { policy, openPositions: ledger.positions.length })
          : bypassedConvictionSummary({ policy, openPositions: ledger.positions.length });
        await persistPipeline({
          generatedAt: time,
          execution: "paper",
          liveExecution: "locked",
          mode: state.mode,
          regime: lastRegime.regime || "neutral",
          screenedCount: 0,
          broadUniverseCount: funnel.broadUniverseCount || 0,
          shortlistCount: funnel.shortlistCount || 0,
          portfolioPriorityCount: funnel.portfolioPriorityCount || 0,
          funnelSummary: funnel.funnelSummary || null,
          scanReason: "Atlas ve Yahoo verisi yok veya eski · tarama yapılmadı",
          candidates: [],
          conviction: staleConviction,
          topSignal: { symbol: null, mode: state.mode, side: "hold", score: 0, rationale: "Veri eski veya yok · yeni giriş yok", regime: lastRegime.regime || "neutral" },
          riskGate: staleGate,
          dataSource,
          dataSourceLabel: dataSourceLabel(dataSource),
          sessionPhase: phaseInfo.phase,
          sessionPhaseLabel: phaseInfo.phaseLabel,
          dataFresh: false,
          atlasAgeMs: Number.isFinite(atlasQuotes?.ageMs) ? atlasQuotes.ageMs : null,
          fallbackReason: lastFallbackReason
        });
        await log({
          time, mode: state.mode, symbol: null, action: "hold",
          reason: "Veri eski veya yok · yeni giriş yok",
          price: null, quantity: 0,
          checks: [{ name: "dataFreshness", passed: false }],
          dataAgeMs,
          dataSource,
          sessionPhase: phaseInfo.phase,
          riskGate: staleGate,
          conviction: staleConviction
        });
        await persist();
        return statusSync();
      }

      if (!dataFresh) {
        ledger.dataGaps += 1;
        ledger.blockedEntriesOnStaleData += 1;
      }

      const capturedAt = quotes.snapshot?.capturedAt || time;
      rememberSamples(quotes, capturedAt);
      const markedQuotes = usdQuotes(quotes);
      ledger = markLedgerToMarket(ledger, markedQuotes);

      const executor = resolveExecutor("paper");
      const exits = dataSource === "none" ? [] : evaluateProtectiveExits({ ledger, policy, quotes });
      for (const exit of exits) {
        const verdict = runRiskGate({ decision: exit, ledger, policy, quotes, clock, regime: lastRegime.regime });
        if (!verdict.allowed) {
          await log({
            time, mode: state.mode, symbol: exit.symbol, action: "hold",
            reason: verdict.vetoReasons[0] || "Koruyucu çıkış veto edildi",
            price: exit.price, quantity: 0, checks: verdict.checks, dataAgeMs, dataSource, sessionPhase: phaseInfo.phase, riskGate: verdict
          });
          continue;
        }
        const executed = await executor.execute({
          ledger,
          order: { side: exit.reason === "stop" ? "stop" : "sell", symbol: exit.symbol, quantity: verdict.quantity, price: verdict.price, reason: exit.reason, time }
        });
        ledger = executed.ledger;
        await log({
          time, mode: state.mode, symbol: exit.symbol, action: "sell",
          reason: exit.reason === "stop" ? "Stop-loss tetiklendi" : "Hedef fiyata ulaşıldı",
          price: verdict.price, quantity: verdict.quantity, checks: verdict.checks, dataAgeMs,
          dataSource, sessionPhase: phaseInfo.phase, riskGate: verdict
        });
      }

      if (policy.killSwitch) {
        state.lastReason = "Kill Switch açık · yeni giriş yok";
        const killGate = {
          allowed: false,
          decision: "veto",
          vetoReasons: ["Kill Switch açık · yeni giriş yok"],
          checks: [{ name: "killSwitch", passed: false, detail: "Kill Switch açık" }],
          neden: "Veto: Kill Switch açık · yeni giriş yok"
        };
        const killConviction = isConvictionEnabled(policy)
          ? publicConvictionSummary({
            enabled: true,
            passed: false,
            passedFilters: 0,
            minConvictionScore: policy.minConvictionScore,
            maxConcurrentPositions: policy.maxConcurrentPositions,
            openPositions: ledger.positions.length,
            selectedSymbol: null,
            checks: [],
            rejectedReasons: ["Kill Switch açık · yeni giriş yok"],
            verdict: "Kill Switch açık · yeni giriş yok"
          }, { policy, openPositions: ledger.positions.length })
          : bypassedConvictionSummary({ policy, openPositions: ledger.positions.length });
        await persistPipeline({
          generatedAt: time,
          execution: "paper",
          liveExecution: "locked",
          mode: state.mode,
          regime: lastRegime.regime || "neutral",
          screenedCount: 0,
          scanReason: "Kill Switch açık · tarama yapılmadı",
          candidates: [],
          conviction: killConviction,
          topSignal: { symbol: null, mode: state.mode, side: "hold", score: 0, rationale: "Kill Switch açık · yeni giriş yok", regime: lastRegime.regime || "neutral" },
          riskGate: killGate,
          dataSource,
          dataSourceLabel: dataSourceLabel(dataSource),
          sessionPhase: phaseInfo.phase,
          sessionPhaseLabel: phaseInfo.phaseLabel
        });
        await log({
          time, mode: state.mode, symbol: null, action: "hold",
          reason: "Kill Switch açık · yeni giriş yok",
          price: null, quantity: 0,
          checks: [{ name: "killSwitch", passed: false }],
          dataAgeMs,
          dataSource,
          sessionPhase: phaseInfo.phase,
          riskGate: killGate,
          conviction: killConviction
        });
        state.lastCycleAt = time;
        await persist();
        return statusSync();
      }

      const dailyLossLimit = policy.capital * policy.maxDailyLossPercent / 100;
      if (ledger.dailyRealizedLoss >= dailyLossLimit || ledgerDrawdownPercent(ledger) >= policy.maxDrawdownPercent) {
        const reason = ledger.dailyRealizedLoss >= dailyLossLimit ? "Günlük zarar limiti · yeni giriş yok" : "Azami düşüş limiti · yeni giriş yok";
        const scanReason = ledger.dailyRealizedLoss >= dailyLossLimit
          ? "Günlük zarar limiti · tarama yapılmadı"
          : "Azami düşüş limiti · tarama yapılmadı";
        state.lastReason = reason;
        const haltGate = {
          allowed: false,
          decision: "veto",
          vetoReasons: [reason],
          checks: [
            { name: "dailyLoss", passed: ledger.dailyRealizedLoss < dailyLossLimit, detail: reason },
            { name: "maxDrawdown", passed: ledgerDrawdownPercent(ledger) < policy.maxDrawdownPercent, detail: reason }
          ],
          neden: `Veto: ${reason}`
        };
        await persistPipeline({
          generatedAt: time,
          execution: "paper",
          liveExecution: "locked",
          mode: state.mode,
          regime: lastRegime.regime || "neutral",
          screenedCount: 0,
          scanReason,
          candidates: [],
          conviction: isConvictionEnabled(policy)
            ? publicConvictionSummary({
              enabled: true,
              passed: false,
              passedFilters: 0,
              minConvictionScore: policy.minConvictionScore,
              maxConcurrentPositions: policy.maxConcurrentPositions,
              openPositions: ledger.positions.length,
              selectedSymbol: null,
              checks: [],
              rejectedReasons: [reason],
              verdict: reason
            }, { policy, openPositions: ledger.positions.length })
            : bypassedConvictionSummary({ policy, openPositions: ledger.positions.length }),
          topSignal: { symbol: null, mode: state.mode, side: "hold", score: 0, rationale: reason, regime: lastRegime.regime || "neutral" },
          riskGate: haltGate,
          dataSource,
          dataSourceLabel: dataSourceLabel(dataSource),
          sessionPhase: phaseInfo.phase,
          sessionPhaseLabel: phaseInfo.phaseLabel
        });
        await log({
          time, mode: state.mode, symbol: null, action: "hold", reason,
          price: null, quantity: 0,
          checks: [
            { name: "dailyLoss", passed: ledger.dailyRealizedLoss < dailyLossLimit },
            { name: "maxDrawdown", passed: ledgerDrawdownPercent(ledger) < policy.maxDrawdownPercent }
          ],
          dataAgeMs,
          dataSource,
          sessionPhase: phaseInfo.phase,
          riskGate: haltGate
        });
        state.lastCycleAt = time;
        await persist();
        return statusSync();
      }

      resolveActiveMode(state.mode);
      const symbols = markedQuotes.map(quote => quote.symbol);
      const archive = await reader("atlas-chart-history.json", []);
      const chartBars = loadChartBars(archive, symbols, now, { extendedHours });
      const bars = mergeBars(mergeBars(chartBars, sessionBarsFromYahoo), quotesToSampleBars(state.samples));
      const dailyBars = await loadDailyHistories(symbols);
      if (now - lastRegime.at > 60_000) {
        try {
          lastRegime = { ...classifyMarketRegime({ benchmarkBars: { SPY: dailyBars.SPY, QQQ: dailyBars.QQQ }, fallbackBars: dailyBars }), at: now };
        } catch {
          lastRegime = { regime: lastRegime.regime || "neutral", at: now };
        }
      }
      const pipeline = runSignalPipeline({
        mode: state.mode,
        quotes,
        sessionBars: bars,
        dailyBars,
        positions: ledger.positions,
        policy,
        clock,
        dataFresh,
        regime: lastRegime.regime,
        dataSource,
        funnel
      });
      lastRegime = { regime: pipeline.regime || lastRegime.regime || "neutral", at: lastRegime.at || now };
      const decisions = pipeline.decisions?.length ? pipeline.decisions : [{ action: "hold", symbol: null, reason: "Mod karar üretmedi" }];
      let lastGate = null;

      for (const raw of decisions) {
        const decision = raw.action ? { ...raw } : signalToDecision(pipeline.topSignal);
        if (isConvictionEnabled(policy) && decision.action === "buy" && isEquityConvictionMode(state.mode) && Number.isFinite(pipeline.topSignal?.score)) {
          decision.score = pipeline.topSignal.score;
          if (Number.isFinite(pipeline.topSignal.stopLoss)) decision.stop = pipeline.topSignal.stopLoss;
        }
        if (decision.action === "buy") {
          decision.metrics = { ...(pipeline.topSignal?.metrics || {}), ...(decision.metrics || {}) };
          decision.price = Number.isFinite(decision.price) ? decision.price : pipeline.topSignal?.entryPrice;
          decision.dataFresh = dataFresh;
        }
        const verdict = runRiskGate({ decision, ledger, policy, quotes, clock, regime: pipeline.regime });
        lastGate = verdict;
        if (decision.action === "hold" || !verdict.allowed) {
          await log({
            time, mode: state.mode, symbol: decision.symbol, action: !verdict.allowed && decision.action === "buy" ? "buy" : (decision.action === "hold" || !verdict.allowed ? "hold" : decision.action),
            reason: verdict.allowed ? (decision.reason || "Bekle") : (verdict.vetoReasons[0] || decision.reason || "Risk kapısı veto etti"),
            price: verdict.price, quantity: 0, checks: verdict.checks, dataAgeMs,
            dataSource, sessionPhase: phaseInfo.phase,
            regime: pipeline.regime, signal: pipeline.topSignal, riskGate: verdict,
            conviction: pipeline.conviction
          });
          if (!verdict.allowed && decision.action === "buy") state.lastReason = verdict.vetoReasons[0] || "Risk kapısı veto etti";
          else state.lastReason = decision.reason || "Bekle";
          continue;
        }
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
            time
          }
        });
        ledger = executed.ledger;
        state.lastReason = decision.reason;
        await log({
          time, mode: state.mode, symbol: decision.symbol, action: decision.action,
          reason: decision.reason, price: verdict.price, quantity: verdict.quantity,
          checks: verdict.checks, dataAgeMs,
          dataSource, sessionPhase: phaseInfo.phase,
          regime: pipeline.regime, signal: pipeline.topSignal, riskGate: verdict,
          conviction: pipeline.conviction
        });
      }

      await persistPipeline({
        ...pipeline,
        conviction: publicConvictionSummary(pipeline.conviction, { policy, openPositions: ledger.positions.length }),
        riskGate: lastGate,
        topSignal: pipeline.topSignal,
        dataSource,
        dataSourceLabel: dataSourceLabel(dataSource),
        sessionPhase: phaseInfo.phase,
        sessionPhaseLabel: phaseInfo.phaseLabel,
        dataFresh,
        atlasAgeMs: Number.isFinite(atlasQuotes?.ageMs) ? atlasQuotes.ageMs : null,
        fallbackReason: lastFallbackReason,
        broadUniverseCount: funnel.broadUniverseCount || pipeline.broadUniverseCount || 0,
        shortlistCount: funnel.shortlistCount || pipeline.shortlistCount || 0,
        portfolioPriorityCount: funnel.portfolioPriorityCount || pipeline.portfolioPriorityCount || 0,
        funnelSummary: funnel.funnelSummary || pipeline.funnelSummary || null,
        filteredPriority: funnel.filteredPriority || []
      });

      state.lastSnapshotAt = capturedAt;
      state.lastCycleAt = time;
      await persist();
      return statusSync();
    } catch (error) {
      state.lastReason = String(error?.message || "Bot döngü hatası").slice(0, 150);
      await log({
        time, mode: state.mode, symbol: null, action: "hold",
        reason: state.lastReason, price: null, quantity: 0,
        checks: [{ name: "cycle", passed: false }], dataAgeMs: null
      });
      await persist();
      return statusSync();
    } finally {
      runningCycle = false;
    }
  }

  function statusSync() {
    const mode = getStrategyMode(state.mode);
    return {
      running: state.running,
      mode: state.mode,
      modeLabel: mode?.label || state.mode,
      modes: listStrategyModes(),
      priorityModes: listPriorityModes(),
      pipeline: lastPipeline ? {
        screenedCount: lastPipeline.screenedCount || 0,
        broadUniverseCount: lastPipeline.broadUniverseCount || 0,
        shortlistCount: lastPipeline.shortlistCount || 0,
        portfolioPriorityCount: lastPipeline.portfolioPriorityCount || 0,
        funnelSummary: lastPipeline.funnelSummary || null,
        filteredPriority: lastPipeline.filteredPriority || [],
        scanReason: lastPipeline.scanReason || null,
        topSignal: lastPipeline.topSignal || null,
        riskGate: lastPipeline.riskGate || null,
        regime: lastPipeline.regime || lastRegime.regime || "neutral",
        candidates: lastPipeline.candidates || [],
        conviction: publicConvictionSummary(lastPipeline.conviction, { policy, openPositions: ledger.positions.length }),
        generatedAt: lastPipeline.generatedAt || null,
        dataSource: lastPipeline.dataSource || lastDataSource,
        dataSourceLabel: lastPipeline.dataSourceLabel || dataSourceLabel(lastPipeline.dataSource || lastDataSource),
        sessionPhase: lastPipeline.sessionPhase || lastSessionPhase,
        sessionPhaseLabel: lastPipeline.sessionPhaseLabel || marketPhase(new Date(nowFn())).phaseLabel,
        dataFresh: lastPipeline.dataFresh !== false,
        atlasAgeMs: lastPipeline.atlasAgeMs ?? (Number.isFinite(lastAtlasQuotes?.ageMs) ? lastAtlasQuotes.ageMs : null),
        fallbackReason: lastPipeline.fallbackReason || lastFallbackReason
      } : null,
      conviction: isConvictionEnabled(policy)
        ? (lastPipeline?.conviction
          ? publicConvictionSummary(lastPipeline.conviction, { policy, openPositions: ledger.positions.length })
          : publicConvictionSummary(null, { policy, openPositions: ledger.positions.length }))
        : bypassedConvictionSummary({ policy, openPositions: ledger.positions.length }),
      killSwitch: policy.killSwitch,
      lastReason: state.lastReason,
      lastCycleAt: state.lastCycleAt,
      startedAt: state.startedAt,
      execution: "paper",
      liveExecution: "locked",
      liveLocked: true,
      badge: "CANLI · kilitli",
      executor: describeExecutors(),
      policy: publicRiskPolicy(policy),
      regime: lastRegime.regime || "neutral",
      dataSource: lastPipeline?.dataSource || lastDataSource,
      dataSourceLabel: lastPipeline?.dataSourceLabel || dataSourceLabel(lastPipeline?.dataSource || lastDataSource),
      atlasAgeMs: Number.isFinite(lastAtlasQuotes?.ageMs) ? lastAtlasQuotes.ageMs : (lastPipeline?.atlasAgeMs ?? null),
      atlasMaxAgeMs: ATLAS_QUOTE_MAX_AGE_MS,
      fallbackReason: lastFallbackReason,
      sessionPhase: lastPipeline?.sessionPhase || lastSessionPhase || marketPhase(new Date(nowFn())).phase,
      sessionPhaseLabel: lastPipeline?.sessionPhaseLabel || marketPhase(new Date(nowFn())).phaseLabel,
      extendedHoursEnabled: isExtendedHoursEnabled(policy),
      ledger: publicLedger(ledger, policy),
      qualification: evaluatePaperQualification({ ledger, policy, thresholds: qualificationThresholds })
    };
  }

  const timer = enabledTimer ? setInterval(() => { cycle().catch(() => {}); }, intervalMs) : null;
  timer?.unref();

  return {
    ready: () => ready,
    cycle,
    async runCycle() {
      await ready;
      const status = await cycle({ force: true });
      return {
        ...status,
        pipeline: lastPipeline,
        trace: lastPipeline,
        execution: "paper",
        liveExecution: "locked"
      };
    },
    async status() { await ready; return statusSync(); },
    async getPolicy() { await ready; return publicRiskPolicy(policy); },
    async putPolicy(body = {}) {
      await ready;
      const next = normalizeRiskPolicy(body, { partial: true, current: policy });
      if (policy.killSwitch && next.killSwitch === false && body.killSwitch !== false) next.killSwitch = true;
      if (next.capital !== ledger.capital) {
        ledger = applyCapitalDelta(ledger, next.capital);
      }
      policy = next;
      await persist();
      return publicRiskPolicy(policy);
    },
    async setMode(id) {
      await ready;
      const mode = resolveActiveMode(id);
      state.mode = mode.id;
      await persist();
      return statusSync();
    },
    async start() {
      await ready;
      resolveExecutor(state.executor);
      state.running = true;
      state.startedAt = new Date(nowFn()).toISOString();
      state.lastReason = "Bot çalışıyor";
      await persist();
      await cycle({ force: true });
      return statusSync();
    },
    async stop() {
      await ready;
      state.running = false;
      state.lastReason = "Bot durdu";
      await persist();
      return statusSync();
    },
    async setKillSwitch({ enabled, closePositions = false } = {}) {
      await ready;
      if (typeof enabled !== "boolean") throw new Error("Kill Switch yalnızca açık veya kapalı olabilir");
      policy = { ...policy, killSwitch: enabled };
      if (enabled && closePositions) {
        const atlasQuotes = await loadQuotes();
        let quotes = atlasQuotes;
        if (!atlasQuotesFresh(atlasQuotes)) {
          const yahoo = await loadExtendedHoursMarket(uniqueUsSymbols(ledger.positions.map(position => position.symbol)), {
            now: nowFn(),
            ...(typeof loadIntraday === "function" ? { loadIntraday } : {})
          });
          if (yahoo?.connected && yahoo.quotes?.length) {
            quotes = { connected: true, stale: yahoo.stale === true, ageMs: yahoo.ageMs, dataSource: "yahoo-extended", snapshot: yahoo.snapshot };
          }
        }
        const time = new Date(nowFn()).toISOString();
        for (const position of [...ledger.positions]) {
          const quote = usdQuotes(quotes).find(item => item.symbol === position.symbol);
          const price = quote?.price || position.lastPrice;
          if (!(price > 0)) continue;
          ledger = closeLedgerPosition(ledger, position.symbol, price, "Kill Switch · paper pozisyon kapatıldı", time);
          await log({
            time, mode: state.mode, symbol: position.symbol, action: "sell",
            reason: "Kill Switch · açık paper pozisyon kapatıldı",
            price, quantity: position.quantity,
            checks: [{ name: "killSwitch", passed: false }],
            dataAgeMs: quotes?.ageMs ?? null
          });
        }
      }
      await persist();
      return { killSwitch: policy.killSwitch, closedPositions: Boolean(enabled && closePositions), ledger: publicLedger(ledger, policy) };
    },
    async decisions(limit = 100) {
      await ready;
      return { execution: "paper", decisions: await readDecisions({ directory, limit }) };
    },
    async postmortem() {
      await ready;
      const quotes = await loadQuotes();
      return buildPostmortem({ quotes, directory, reader, writer });
    },
    async getLedger() {
      await ready;
      return publicLedger(ledger, policy);
    },
    async resetPaper() {
      await ready;
      ledger = createPaperLedger(policy);
      const time = new Date(nowFn()).toISOString();
      state.lastReason = "Paper defteri mevcut sermaye ile sıfırlandı";
      await log({
        time,
        mode: state.mode,
        symbol: null,
        action: "hold",
        reason: "Paper defteri mevcut sermaye ile sıfırlandı",
        price: null,
        quantity: 0,
        checks: [{ name: "paperReset", passed: true }]
      });
      await persist();
      return statusSync();
    },
    async backtest({ mode, symbol } = {}) {
      await ready;
      const requestedMode = mode || state.mode || "swing";
      resolveActiveMode(requestedMode);
      const requestedSymbol = String(symbol || "SPY").trim().toUpperCase();
      const dailyBars = await loadDailyHistories(backtestUniverse(requestedSymbol));
      const liveLedgerBefore = JSON.stringify(ledger);
      const result = await runPaperBacktest({
        mode: requestedMode,
        symbol: requestedSymbol,
        dailyBars,
        policy
      });
      if (JSON.stringify(ledger) !== liveLedgerBefore) {
        throw new Error("Paper backtest canlı defteri değiştirmemelidir");
      }
      await writer(PAPER_BACKTEST_FILE, result);
      return result;
    },
    async qualification() {
      await ready;
      return evaluatePaperQualification({ ledger, policy, thresholds: qualificationThresholds });
    },
    async setQualificationThresholds(body = {}) {
      await ready;
      qualificationThresholds = { ...qualificationThresholds, ...body };
      const report = evaluatePaperQualification({ ledger, policy, thresholds: qualificationThresholds });
      qualificationThresholds = report.thresholds;
      await persist();
      return report;
    },
    async selectExecutor(id) {
      await ready;
      resolveExecutor(id);
      state.executor = "paper";
      await persist();
      return describeExecutors();
    },
    stopTimer() { if (timer) clearInterval(timer); }
  };
}
