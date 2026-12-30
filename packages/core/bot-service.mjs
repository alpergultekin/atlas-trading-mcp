import { ALPACA_MAX_TRADE_AGE_MS } from "./alpaca-quotes.mjs";
import { FILL_QUANTITY_TOLERANCE, filledQuantity, notificationConfirmsFill, portfolioBaseline } from "./live-fill-reconcile.mjs";
import { atlasObservations, extendedAtlasBars, regularAtlasBars } from "./atlas-observations.mjs";
import { appendDecision, readDecisions } from "./decision-log.mjs";
import { evaluateProtectiveExits } from "./evaluate-risk.mjs";
import { createBrowserOrderQueue } from "./browser-order-queue.mjs";
import { describeExecutors, liveGuardrailBlock, resolveExecutor } from "./executors.mjs";
import {
  loadOrderPanelSchema,
  publicOrderPanelSchema,
  saveOrderPanelSchema
} from "./order-panel-schema.mjs";
import { preserveLegacyPaperFiles } from "./legacy-paper.mjs";
import { getStrategyMode, listPriorityModes, listStrategyModes, resolveActiveMode } from "./strategy-modes.mjs";
import { TREND_CLUB_SLOTS, TREND_CLUB_UNIVERSE, trendClubPlan } from "./modes/trend-club.mjs";
import { MONTHLY_STRENGTH_SLOTS, MONTHLY_STRENGTH_UNIVERSE, monthlySlotQuantity, monthlyStrengthPlan } from "./modes/monthly-strength.mjs";
import { projectSessionVolume } from "./intraday-volume.mjs";
import { mergeBars, quotesToSampleBars } from "./modes/samples.mjs";
import { usdQuotes } from "./modes/contract.mjs";
import { bypassedConvictionSummary, isEquityConvictionMode, publicConvictionSummary } from "./conviction-filter.mjs";
import { MODE_SIGNALS_FILE, runSignalPipeline, signalToDecision } from "./signal-pipeline.mjs";
import { runRiskGate } from "./risk-gate.mjs";
import { applyLedgerOrder,
  applyCapitalDelta,
  closeLedgerPosition,
  createPaperLedger,
  ledgerDrawdownPercent,
  ledgerEquity,
  markLedgerToMarket,
  PAPER_LEDGER_FILE,
  publicLedger,
  recordLedgerSession,
  rollLedgerDay
} from "./paper-ledger.mjs";
import { evaluatePaperQualification, DEFAULT_QUALIFICATION } from "./paper-qualification.mjs";
import { marketClock, marketPhase, marketSession, readResearchFile, writeResearchFile } from "./research-schedule.mjs";
import { DEFAULT_RISK_POLICY, isConvictionEnabled, isExtendedHoursEnabled, loadRiskPolicy, publicRiskPolicy, saveRiskPolicy, normalizeRiskPolicy, normalizeExecutionMode } from "./risk-policy.mjs";
import { loadDailyBars, loadExtendedHoursMarket, loadHourlyBars, mapPool } from "./market-history.mjs";
import { backtestUniverse, PAPER_BACKTEST_FILE, runPaperBacktest } from "./paper-backtest.mjs";
import { classifyMarketRegime } from "./stock-screener.mjs";
import { getDataDirectory } from "./storage-path.mjs";
import { buildPostmortem } from "./postmortem-service.mjs";
import { ATLAS_QUOTE_MAX_AGE_MS, evaluateSnapshotFreshness } from "./snapshot-status.mjs";
import {
  createBroadScreener,
  usSymbolsFromPortfolio,
  usSymbolsFromQuotes
} from "./broad-screener.mjs";
import { uniqueUsSymbols } from "./us-universe.mjs";
import {
  applySleeveCapital,
  combinedSleeveTotals,
  createSleeve,
  defaultMaxOrderValue,
  defaultSleeveName,
  MAX_SLEEVES,
  migrateSleeves,
  nextSleeveId,
  PAPER_SLEEVES_FILE,
  persistableSleeves,
  publicSleeve,
  sleeveIndex,
  sleevePolicy
} from "./paper-sleeves.mjs";
import { compareBotToPortfolio } from "./portfolio-comparison.mjs";
import {
  DEFAULT_PERFORMANCE_PERIOD,
  PERFORMANCE_SERIES_FILE,
  emptyPerformanceSeries,
  normalizePerformanceSeries,
  recordPerformanceSeries,
  resolvePerformancePeriod
} from "./performance-series.mjs";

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
    lastPipeline: null,
    activeSleeveId: "sleeve-1"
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
  if (source === "alpaca-iex") return "Alpaca IEX";
  return "Veri yok";
}

function emptyQuotes() {
  return { connected: false, stale: true, ageMs: null, snapshot: null, dataSource: "none" };
}

function applyTrailingStop(ledger, decision) {
  if (!decision || decision.action !== "hold" || !decision.symbol || !Number.isFinite(decision.stop)) return ledger;
  const next = structuredClone(ledger);
  const position = next.positions.find(item => item.symbol === decision.symbol);
  if (!position) return ledger;
  if (!Number.isFinite(position.stop) || decision.stop > position.stop) {
    position.stop = decision.stop;
    return next;
  }
  return ledger;
}

const REJECTED_RETRY_MS = 5 * 60_000;
const CRYPTO_DRY_RUN_TTL_MS = 5 * 60_000;
// Cheaper shares have wide spreads and can collapse or become unsellable; no sleeve buys them.
const MIN_BUY_PRICE = 5;
const isPaperSleeve = sleeve => (sleeve?.executionMode || "paper") === "paper";

function assertModeExecution(modeId, executionMode) {
  const mode = getStrategyMode(modeId);
  if (mode?.paperOnly && executionMode !== "paper") throw new Error(`${mode.label} yalnızca Paper kovada çalışır`);
}
const LIVE_BUY_SOURCES = new Set(["atlas-live", "alpaca-iex"]);

export function createBotService({
  enabledTimer = false,
  loadQuotes = async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
  reader = readResearchFile,
  writer = writeResearchFile,
  directory = getDataDirectory(),
  intervalMs = 10_000,
  nowFn = () => Date.now(),
  loadBars = loadDailyBars,
  loadHourly = loadHourlyBars,
  loadIntraday,
  loadPortfolio,
  loadAlpaca
} = {}) {
  let policy = { ...DEFAULT_RISK_POLICY, allowedSymbols: [] };
  let sleeves = [];
  let activeSleeveId = "sleeve-1";
  let executorId = "paper";
  let qualificationThresholds = { ...DEFAULT_QUALIFICATION };
  let runningCycle = false;
  let ready = null;
  let lastRegime = { regime: "neutral", at: 0 };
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
  let performanceSeries = emptyPerformanceSeries();
  const orderQueue = createBrowserOrderQueue({ reader, writer, nowFn });
  let orderPanelSchema = null;

  function activeSleeve() {
    return sleeves.find(item => item.id === activeSleeveId) || sleeves[0];
  }

  function getSleeve(id) {
    const sleeve = sleeves.find(item => item.id === id);
    if (!sleeve) throw new Error("Kova bulunamadı");
    return sleeve;
  }

  function resolveSleeve(id) {
    return id ? getSleeve(id) : activeSleeve();
  }

  function syncPolicyFromSleeve(sleeve = activeSleeve()) {
    if (!sleeve) return;
    policy = { ...policy, capital: sleeve.capital, maxOrderValue: sleeve.maxOrderValue };
  }

  function persistState() {
    const sleeve = activeSleeve();
    return {
      ...defaultState(),
      running: Boolean(sleeve?.running),
      mode: sleeve?.mode || "day",
      executor: "paper",
      samples: sleeve?.samples || {},
      lastSnapshotAt: sleeve?.lastSnapshotAt || null,
      lastCycleAt: sleeve?.lastCycleAt || null,
      lastReason: sleeve?.lastReason || "Bot durdu",
      startedAt: sleeve?.startedAt || null,
      lastPipeline: sleeve?.lastPipeline || null,
      activeSleeveId,
      sleeves: sleeves.map(item => ({
        id: item.id,
        name: item.name,
        mode: item.mode,
        running: item.running,
        capital: item.capital,
        maxOrderValue: item.maxOrderValue
      }))
    };
  }

  const persist = async () => {
    const sleeve = activeSleeve();
    syncPolicyFromSleeve(sleeve);
    await writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...policy, updatedAt: new Date(nowFn()).toISOString() });
    await writer(PAPER_LEDGER_FILE, sleeve.ledger);
    await writer(BOT_STATE_FILE, persistState());
    await writer(PAPER_SLEEVES_FILE, persistableSleeves({ activeSleeveId, sleeves }));
    await writer("paper-qualification.json", qualificationThresholds);
  };

  ready = (async () => {
    await preserveLegacyPaperFiles({ directory });
    policy = await loadRiskPolicy(reader);
    const savedLedger = createPaperLedger(policy, await reader(PAPER_LEDGER_FILE, {}));
    const savedState = await reader(BOT_STATE_FILE, null);
    const state = savedState && typeof savedState === "object"
      ? { ...defaultState(), ...savedState, samples: savedState.samples && typeof savedState.samples === "object" ? savedState.samples : {} }
      : defaultState();
    if (!getStrategyMode(state.mode)?.active) state.mode = "day";
    state.executor = "paper";
    executorId = "paper";
    const savedSleeves = await reader(PAPER_SLEEVES_FILE, null);
    const migrated = migrateSleeves({ saved: savedSleeves, ledger: savedLedger, state, policy });
    sleeves = migrated.sleeves;
    activeSleeveId = migrated.activeSleeveId;
    const savedThresholds = await reader("paper-qualification.json", null);
    if (savedThresholds) {
      try { qualificationThresholds = { ...DEFAULT_QUALIFICATION, ...savedThresholds }; } catch { /* keep defaults */ }
    }
    await orderQueue.ready();
    orderPanelSchema = await loadOrderPanelSchema(reader);
    performanceSeries = normalizePerformanceSeries(await reader(PERFORMANCE_SERIES_FILE, null));
    if (!(await reader(PAPER_LEDGER_FILE, null))) await writer(PAPER_LEDGER_FILE, activeSleeve().ledger);
    if (!(await reader("risk-policy.json", null))) await writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...policy });
    for (const sleeve of sleeves) {
      const emptyLedger = sleeve.ledger.trades.length === 0 && sleeve.ledger.positions.length === 0;
      const targetCapital = sleeve.id === activeSleeveId && !savedSleeves ? policy.capital : sleeve.capital;
      if (targetCapital !== sleeve.ledger.capital && (emptyLedger || targetCapital > sleeve.ledger.capital)) {
        sleeve.ledger = applyCapitalDelta(sleeve.ledger, targetCapital);
        sleeve.capital = sleeve.ledger.capital;
      }
    }
    syncPolicyFromSleeve();
    if (migrated.migrated || !(await reader(PAPER_SLEEVES_FILE, null))) await persist();
  })();

  async function log(entry, sleeve = activeSleeve()) {
    return appendDecision({
      ...entry,
      mode: entry.mode || sleeve?.mode,
      sleeveId: sleeve?.id || activeSleeveId,
      regime: entry.regime || lastRegime.regime || "neutral",
      execution: "paper"
    }, { directory });
  }

  async function reconcileLiveFills() {
    const waiting = orderQueue.unresolvedLive().filter(order => order.status === "submitted" && order.baseline);
    if (!waiting.length) return;
    const portfolio = await loadPortfolioSafe();
    for (const order of waiting) {
      const quantity = filledQuantity(order, portfolio);
      if (quantity) await orderQueue.noteEvidence(order.clientOrderId, { quantity });
    }
  }

  // Browser sleeves change their ledger only here: a confirmed live fill, or a Dry-Run form that was filled.
  async function settleLiveFills() {
    let applied = 0;
    for (const order of orderQueue.unappliedFills()) {
      const sleeve = sleeves.find(item => item.id === order.sleeveId);
      if (sleeve) {
        try {
          let quantity = order.filledQuantity || order.quantity || order.notionalUsd / order.expectedPrice;
          const price = order.filledQuantity ? order.notionalUsd / order.filledQuantity : order.expectedPrice;
          const held = sleeve.ledger.positions.find(item => item.symbol === order.symbol)?.quantity;
          // A dollar-sized sell differs slightly from the recorded quantity; close the position instead of leaving dust.
          if (order.side === "sell" && held && Math.abs(held - quantity) <= held * FILL_QUANTITY_TOLERANCE) quantity = held;
          sleeve.ledger = applyLedgerOrder({
            ledger: sleeve.ledger,
            side: order.side,
            symbol: order.symbol,
            quantity,
            price,
            stop: order.intent?.stop,
            target: order.intent?.target,
            reason: order.intent?.reason,
            time: order.completedAt,
            mode: order.mode,
            fee: policy.liveGuardrails?.feePerOrderUsd
          });
          sleeve.lastReason = order.mode === "browser_live"
            ? `Canlı emir gerçekleşti · ${order.symbol}`
            : `Dry-Run formu dolduruldu · ${order.symbol} deneme kaydına işlendi`;
        } catch (error) {
          sleeve.lastReason = `Tarayıcı emri deftere işlenemedi · ${order.symbol} · ${error.message}`.slice(0, 180);
        }
      }
      await orderQueue.markApplied(order.clientOrderId);
      applied += 1;
    }
    return applied;
  }

  async function enqueueBrowserOrder(sleeve, order) {
    const mode = sleeve?.executionMode || "paper";
    if (mode === "paper") return null;
    if (policy.killSwitch) {
      const reason = "Kill Switch açık · tarayıcı emri kuyruğa alınmadı";
      sleeve.lastReason = reason;
      return { blocked: true, neden: reason };
    }
    const notionalUsd = Number(order.notionalUsd ?? (Number(order.quantity) * Number(order.price)));
    // A refused form (closed tab, price moved) must not be retried on every ten second cycle.
    if (orderQueue.recentlyRejected(sleeve.id, order.symbol, order.side, REJECTED_RETRY_MS)) {
      const neden = `Atlas emri az önce reddetti · ${order.symbol} · 5 dakika sonra yeniden denenir`;
      sleeve.lastReason = neden;
      return { blocked: true, neden };
    }
    if (mode === "browser_dry_run") {
      const waiting = orderQueue.inFlightDryRun(sleeve.id);
      if (waiting) {
        const neden = `Önceki Dry-Run sonucu bekleniyor · ${waiting.symbol}`;
        sleeve.lastReason = neden;
        return { blocked: true, neden };
      }
    }
    if (mode === "browser_live") {
      if (order.side === "buy" && !(Number(order.price) >= MIN_BUY_PRICE)) {
        const neden = `$${MIN_BUY_PRICE} altındaki hisse canlıda alınmaz · ${order.symbol}`;
        sleeve.lastReason = neden;
        return { blocked: true, neden };
      }
      const open = orderQueue.unresolvedLive(sleeve.id)
        .find(item => order.side === "buy" || item.symbol === order.symbol);
      if (open) {
        const neden = `Önceki canlı emir sonuçlanmadı · ${open.symbol} · yeni emir gönderilmedi`;
        sleeve.lastReason = neden;
        return { blocked: true, neden };
      }
      // Sells skip the value cap, so they may never exceed what the bot itself holds.
      const held = sleeve.ledger.positions.find(item => item.symbol === order.symbol)?.quantity || 0;
      if (order.side === "sell" && !(Number(order.quantity) <= held + 1e-8)) {
        const neden = `Botun elindeki adetten fazla canlı satış gönderilmez · ${order.symbol}`;
        sleeve.lastReason = neden;
        return { blocked: true, neden };
      }
      const blocked = liveGuardrailBlock({
        mode,
        side: order.side,
        notionalUsd,
        killSwitch: policy.killSwitch,
        liveGuardrails: policy.liveGuardrails,
        schema: orderPanelSchema,
        liveOrdersToday: orderQueue.liveOrdersToday(new Date(nowFn()).toISOString().slice(0, 10))
      });
      if (blocked) {
        sleeve.lastReason = blocked;
        return { blocked: true, neden: blocked };
      }
    }
    const baseline = mode === "browser_live" ? portfolioBaseline(await loadPortfolioSafe(), order.symbol) : null;
    // The user may have sold by hand, so a fresh portfolio overrules the bot's own record.
    if (order.side === "sell" && baseline && baseline.quantity < Number(order.quantity) * (1 - FILL_QUANTITY_TOLERANCE)) {
      const neden = `Atlas portföyünde yeterli adet yok · ${order.symbol} · satış gönderilmedi`;
      sleeve.lastReason = neden;
      return { blocked: true, neden };
    }
    const executor = resolveExecutor(mode, {
      queue: orderQueue,
      getPolicy: async () => policy,
      getSchema: async () => orderPanelSchema,
      nowFn
    });
    try {
      return await executor.execute({
        ledger: sleeve.ledger,
        order: {
          ...order,
          baseline,
          bookOnResult: mode === "browser_dry_run",
          sleeveId: sleeve.id,
          notionalUsd,
          expectedPrice: order.price,
          maxSlippagePercent: policy.liveGuardrails?.maxSlippagePercent
        }
      });
    } catch (error) {
      const neden = String(error.message || "Tarayıcı emri kuyruğa alınamadı").slice(0, 180);
      sleeve.lastReason = neden;
      return { blocked: true, neden };
    }
  }

  async function persistPipeline(pipeline, sleeve = activeSleeve()) {
    sleeve.lastPipeline = pipeline;
    if (sleeve.id === activeSleeveId) {
      await writer(MODE_SIGNALS_FILE, { schema: "atlas.mode-signals.v1", ...pipeline });
    }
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

  // Price order: Atlas, then Alpaca, then Yahoo. Alpaca replaces Yahoo prices and leaves Atlas ones alone.
  async function loadLiveQuotesFor(symbols, atlasQuotes, now) {
    const base = await loadBaseQuotesFor(symbols, atlasQuotes, now);
    if (typeof loadAlpaca !== "function") return base;
    const current = base.quotes?.snapshot?.quotes || [];
    const fromAtlas = new Set(base.dataSource === "atlas-live" ? current.filter(quote => quote.origin !== "yahoo").map(quote => quote.symbol) : []);
    let alpaca = [];
    try {
      alpaca = await loadAlpaca(uniqueUsSymbols(symbols).filter(symbol => !fromAtlas.has(symbol)), { now });
    } catch {
      return base;
    }
    if (!alpaca.length) return base;
    const bySymbol = new Map(alpaca.map(quote => [quote.symbol, quote]));
    const merged = current.filter(quote => !bySymbol.has(quote.symbol))
      .map(quote => (fromAtlas.has(quote.symbol) || base.dataSource === "atlas-live" ? quote : { ...quote, origin: "yahoo" }))
      .concat(alpaca);
    if (base.dataSource === "atlas-live") {
      return { ...base, quotes: { ...base.quotes, snapshot: { ...base.quotes.snapshot, quotes: merged } } };
    }
    const capturedAt = alpaca.map(quote => quote.capturedAt).sort().at(-1);
    return {
      ...base,
      quotes: {
        connected: true,
        stale: false,
        ageMs: Math.max(0, now - Date.parse(capturedAt)),
        dataSource: "alpaca-iex",
        maxAgeMs: ALPACA_MAX_TRADE_AGE_MS,
        snapshot: { ...(base.quotes?.snapshot || {}), capturedAt, quotes: merged }
      },
      dataSource: "alpaca-iex",
      dataFresh: true
    };
  }

  async function loadBaseQuotesFor(symbols, atlasQuotes, now) {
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
        if (!have.has(quote.symbol)) merged.push({ ...quote, origin: "yahoo" });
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

  function rememberSamples(sleeve, quotes, capturedAt) {
    for (const quote of usdQuotes(quotes)) {
      const list = sleeve.samples[quote.symbol] ||= [];
      if (!list.length || list.at(-1).at !== capturedAt) list.push({ at: capturedAt, price: quote.price });
      sleeve.samples[quote.symbol] = list.slice(-MAX_SAMPLES);
    }
  }

  let monthlyPlan = null;

  async function loadPlanHistories(symbols) {
    const histories = {};
    await mapPool([...symbols], 6, async symbol => {
      try {
        const pending = Promise.resolve(loadBars(symbol, "US"));
        const timeout = new Promise(resolve => setTimeout(() => resolve([]), 3500));
        histories[symbol] = (await Promise.race([pending, timeout])) || [];
      } catch {
        histories[symbol] = [];
      }
    });
    return histories;
  }

  async function loadMonthlyPlan(date) {
    if (monthlyPlan?.ready && monthlyPlan.month === date.slice(0, 7)) return monthlyPlan;
    monthlyPlan = monthlyStrengthPlan(await loadPlanHistories(MONTHLY_STRENGTH_UNIVERSE), date);
    return monthlyPlan;
  }

  let trendClubHistories = null;

  // Completed days do not change during the day, so a full download serves every cycle of that day.
  async function loadTrendClubPlan(date, positions) {
    if (trendClubHistories?.date !== date) {
      const histories = await loadPlanHistories(["QQQ", ...TREND_CLUB_UNIVERSE]);
      if (!trendClubPlan(histories, date).ready) return trendClubPlan(histories, date, positions);
      trendClubHistories = { date, histories };
    }
    const extra = positions.map(item => item.symbol).filter(symbol => !trendClubHistories.histories[symbol]?.length);
    if (extra.length) Object.assign(trendClubHistories.histories, await loadPlanHistories(extra));
    return trendClubPlan(trendClubHistories.histories, date, positions);
  }

  async function screenSleeve(sleeve, { portfolioSymbols, watchlistSymbols, localHistory, clock }) {
    if (sleeve.mode === "monthly_strength") {
      const plan = await loadMonthlyPlan(clock.date);
      return {
        plan,
        broadUniverseCount: MONTHLY_STRENGTH_UNIVERSE.length,
        screenedCount: MONTHLY_STRENGTH_UNIVERSE.length - plan.missing.length,
        shortlistCount: plan.picks.length,
        portfolioPriorityCount: 0,
        funnelSummary: plan.ready
          ? `${MONTHLY_STRENGTH_UNIVERSE.length} fondan bu ay: ${plan.picks.map(pick => pick.symbol).join(", ") || "yok"}`
          : "Fon geçmişi bekleniyor",
        filteredPriority: [],
        candidates: [],
        shortlist: plan.picks.map(pick => pick.symbol)
      };
    }
    if (sleeve.mode === "trend_club") {
      const plan = await loadTrendClubPlan(clock.date, sleeve.ledger.positions);
      return {
        plan,
        broadUniverseCount: TREND_CLUB_UNIVERSE.length,
        screenedCount: plan.screened,
        shortlistCount: plan.picks.length,
        portfolioPriorityCount: 0,
        funnelSummary: plan.ready
          ? `${plan.screened} hisseden dünkü kırılımlar: ${plan.picks.map(pick => pick.symbol).join(", ") || "yok"}`
          : "Hisse geçmişi bekleniyor",
        filteredPriority: [],
        candidates: [],
        shortlist: plan.picks.map(pick => pick.symbol)
      };
    }
    try {
      return await screener.screen({
        mode: sleeve.mode,
        portfolioSymbols,
        watchlistSymbols,
        openPositions: sleeve.ledger.positions,
        allowedSymbols: policy.allowedSymbols,
        localHistories: localHistory,
        regime: lastRegime.regime || "neutral",
        volumeClock: isPaperSleeve(sleeve) ? clock : null
      });
    } catch {
      return {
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
  }

  async function cycleSleeve(sleeve, shared) {
    const {
      now, time, atlasQuotes, phaseInfo, clock, clockNow, session,
      quotes, dataSource, dataFresh, sessionBarsFromYahoo, dataAgeMs,
      funnel, archive
    } = shared;
    const paper = isPaperSleeve(sleeve);
    const monthly = sleeve.mode === "monthly_strength";
    const club = sleeve.mode === "trend_club";
    // These two trade once from a list made of completed days, with no intraday stop and three equal slots.
    const planned = monthly || club;
    const plannedLabel = getStrategyMode(sleeve.mode)?.label;
    // Live and Dry-Run sleeves keep the raw volume and the loss brake that never resets by itself.
    const dailyBars = paper ? projectSessionVolume(shared.dailyBars, clock) : shared.dailyBars;
    const risk = {
      ...sleevePolicy(policy, sleeve),
      lossStreakResetsDaily: paper,
      ...(planned ? { maxOpenPositions: club ? TREND_CLUB_SLOTS : MONTHLY_STRENGTH_SLOTS, convictionEnabled: false } : {})
    };
    let ledger = sleeve.ledger;
    ledger = rollLedgerDay(ledger, clockNow);
    if (session.open && clockNow.minute >= 570) ledger = recordLedgerSession(ledger, clockNow.date);

    if (dataSource === "none") {
      ledger.dataGaps += 1;
      ledger.blockedEntriesOnStaleData += 1;
      sleeve.lastReason = "Veri eski · yeni giriş yok";
      sleeve.lastCycleAt = time;
      const staleGate = {
        allowed: false,
        decision: "veto",
        vetoReasons: ["Veri eski veya yok · yeni giriş yok"],
        checks: [{ name: "dataFreshness", passed: false, detail: "Atlas ve Yahoo kotasyonu taze değil" }],
        neden: "Veto: veri eski veya yok · yeni giriş yok"
      };
      const staleConviction = isConvictionEnabled(risk)
        ? publicConvictionSummary({
          enabled: true,
          passed: false,
          passedFilters: 0,
          minConvictionScore: risk.minConvictionScore,
          maxConcurrentPositions: risk.maxConcurrentPositions,
          openPositions: ledger.positions.length,
          selectedSymbol: null,
          checks: [{ id: "data", label: "Veri ve geçmiş yeterliliği", passed: false, detail: "Atlas ve Yahoo kotasyonu taze değil" }],
          rejectedReasons: ["Veri eski veya yok · yeni giriş yok"],
          verdict: "Veri eski veya yok · yeni giriş yok"
        }, { policy: risk, openPositions: ledger.positions.length })
        : bypassedConvictionSummary({ policy: risk, openPositions: ledger.positions.length });
      await persistPipeline({
        generatedAt: time,
        execution: "paper",
        liveExecution: "locked",
        mode: sleeve.mode,
        regime: lastRegime.regime || "neutral",
        screenedCount: 0,
        broadUniverseCount: funnel.broadUniverseCount || 0,
        shortlistCount: funnel.shortlistCount || 0,
        portfolioPriorityCount: funnel.portfolioPriorityCount || 0,
        funnelSummary: funnel.funnelSummary || null,
        scanReason: "Atlas ve Yahoo verisi yok veya eski · tarama yapılmadı",
        candidates: [],
        conviction: staleConviction,
        topSignal: { symbol: null, mode: sleeve.mode, side: "hold", score: 0, rationale: "Veri eski veya yok · yeni giriş yok", regime: lastRegime.regime || "neutral" },
        riskGate: staleGate,
        dataSource,
        dataSourceLabel: dataSourceLabel(dataSource),
        sessionPhase: phaseInfo.phase,
        sessionPhaseLabel: phaseInfo.phaseLabel,
        dataFresh: false,
        atlasAgeMs: Number.isFinite(atlasQuotes?.ageMs) ? atlasQuotes.ageMs : null,
        fallbackReason: lastFallbackReason
      }, sleeve);
      await log({
        time, mode: sleeve.mode, symbol: null, action: "hold",
        reason: "Veri eski veya yok · yeni giriş yok",
        price: null, quantity: 0,
        checks: [{ name: "dataFreshness", passed: false }],
        dataAgeMs,
        dataSource,
        sessionPhase: phaseInfo.phase,
        riskGate: staleGate,
        conviction: staleConviction
      }, sleeve);
      sleeve.ledger = ledger;
      return;
    }

    if (!dataFresh) {
      ledger.dataGaps += 1;
      ledger.blockedEntriesOnStaleData += 1;
    }

    const capturedAt = quotes.snapshot?.capturedAt || time;
    rememberSamples(sleeve, quotes, capturedAt);
    const markedQuotes = usdQuotes(quotes);
    ledger = markLedgerToMarket(ledger, markedQuotes);

    const executor = resolveExecutor("paper");
    const exits = club ? [] : evaluateProtectiveExits({ ledger, policy: risk, quotes, defaultStop: !monthly });
    for (const exit of exits) {
      const verdict = runRiskGate({ decision: exit, ledger, policy: risk, quotes, clock, regime: lastRegime.regime });
      if (!verdict.allowed) {
        await log({
          time, mode: sleeve.mode, symbol: exit.symbol, action: "hold",
          reason: verdict.vetoReasons[0] || "Koruyucu çıkış veto edildi",
          price: exit.price, quantity: 0, checks: verdict.checks, dataAgeMs, dataSource, sessionPhase: phaseInfo.phase, riskGate: verdict
        }, sleeve);
        continue;
      }
      const live = sleeve.executionMode === "browser_live";
      const deferred = (sleeve.executionMode || "paper") !== "paper";
      if (!deferred) {
        const executed = await executor.execute({
          ledger,
          order: { side: exit.reason === "stop" ? "stop" : "sell", symbol: exit.symbol, quantity: verdict.quantity, price: verdict.price, reason: exit.reason, time }
        });
        ledger = executed.ledger;
      }
      const browserExit = await enqueueBrowserOrder(sleeve, {
        side: "sell",
        symbol: exit.symbol,
        quantity: verdict.quantity,
        price: verdict.price,
        reason: exit.reason
      });
      await log({
        time, mode: sleeve.mode, symbol: exit.symbol, action: deferred && browserExit?.blocked ? "hold" : "sell",
        reason: browserExit?.blocked
          ? browserExit.neden
          : `${exit.reason === "stop" ? "Stop-loss tetiklendi" : "Hedef fiyata ulaşıldı"}${live ? " · canlı emir gerçekleşme bekliyor" : ""}`,
        price: verdict.price, quantity: verdict.quantity, checks: verdict.checks, dataAgeMs,
        dataSource, sessionPhase: phaseInfo.phase, riskGate: verdict
      }, sleeve);
    }

    if (policy.killSwitch) {
      sleeve.lastReason = "Kill Switch açık · yeni giriş yok";
      const killGate = {
        allowed: false,
        decision: "veto",
        vetoReasons: ["Kill Switch açık · yeni giriş yok"],
        checks: [{ name: "killSwitch", passed: false, detail: "Kill Switch açık" }],
        neden: "Veto: Kill Switch açık · yeni giriş yok"
      };
      const killConviction = isConvictionEnabled(risk)
        ? publicConvictionSummary({
          enabled: true,
          passed: false,
          passedFilters: 0,
          minConvictionScore: risk.minConvictionScore,
          maxConcurrentPositions: risk.maxConcurrentPositions,
          openPositions: ledger.positions.length,
          selectedSymbol: null,
          checks: [],
          rejectedReasons: ["Kill Switch açık · yeni giriş yok"],
          verdict: "Kill Switch açık · yeni giriş yok"
        }, { policy: risk, openPositions: ledger.positions.length })
        : bypassedConvictionSummary({ policy: risk, openPositions: ledger.positions.length });
      await persistPipeline({
        generatedAt: time,
        execution: "paper",
        liveExecution: "locked",
        mode: sleeve.mode,
        regime: lastRegime.regime || "neutral",
        screenedCount: 0,
        scanReason: "Kill Switch açık · tarama yapılmadı",
        candidates: [],
        conviction: killConviction,
        topSignal: { symbol: null, mode: sleeve.mode, side: "hold", score: 0, rationale: "Kill Switch açık · yeni giriş yok", regime: lastRegime.regime || "neutral" },
        riskGate: killGate,
        dataSource,
        dataSourceLabel: dataSourceLabel(dataSource),
        sessionPhase: phaseInfo.phase,
        sessionPhaseLabel: phaseInfo.phaseLabel
      }, sleeve);
      await log({
        time, mode: sleeve.mode, symbol: null, action: "hold",
        reason: "Kill Switch açık · yeni giriş yok",
        price: null, quantity: 0,
        checks: [{ name: "killSwitch", passed: false }],
        dataAgeMs,
        dataSource,
        sessionPhase: phaseInfo.phase,
        riskGate: killGate,
        conviction: killConviction
      }, sleeve);
      sleeve.lastCycleAt = time;
      sleeve.ledger = ledger;
      return;
    }

    const dailyLossLimit = risk.capital * risk.maxDailyLossPercent / 100;
    // The planned modes still sell by their own rule; the risk gate refuses their buys on the same limits.
    if (!planned && (ledger.dailyRealizedLoss >= dailyLossLimit || ledgerDrawdownPercent(ledger) >= risk.maxDrawdownPercent)) {
      const reason = ledger.dailyRealizedLoss >= dailyLossLimit ? "Günlük zarar limiti · yeni giriş yok" : "Azami düşüş limiti · yeni giriş yok";
      const scanReason = ledger.dailyRealizedLoss >= dailyLossLimit
        ? "Günlük zarar limiti · tarama yapılmadı"
        : "Azami düşüş limiti · tarama yapılmadı";
      sleeve.lastReason = reason;
      const haltGate = {
        allowed: false,
        decision: "veto",
        vetoReasons: [reason],
        checks: [
          { name: "dailyLoss", passed: ledger.dailyRealizedLoss < dailyLossLimit, detail: reason },
          { name: "maxDrawdown", passed: ledgerDrawdownPercent(ledger) < risk.maxDrawdownPercent, detail: reason }
        ],
        neden: `Veto: ${reason}`
      };
      await persistPipeline({
        generatedAt: time,
        execution: "paper",
        liveExecution: "locked",
        mode: sleeve.mode,
        regime: lastRegime.regime || "neutral",
        screenedCount: 0,
        scanReason,
        candidates: [],
        conviction: isConvictionEnabled(risk)
          ? publicConvictionSummary({
            enabled: true,
            passed: false,
            passedFilters: 0,
            minConvictionScore: risk.minConvictionScore,
            maxConcurrentPositions: risk.maxConcurrentPositions,
            openPositions: ledger.positions.length,
            selectedSymbol: null,
            checks: [],
            rejectedReasons: [reason],
            verdict: reason
          }, { policy: risk, openPositions: ledger.positions.length })
          : bypassedConvictionSummary({ policy: risk, openPositions: ledger.positions.length }),
        topSignal: { symbol: null, mode: sleeve.mode, side: "hold", score: 0, rationale: reason, regime: lastRegime.regime || "neutral" },
        riskGate: haltGate,
        dataSource,
        dataSourceLabel: dataSourceLabel(dataSource),
        sessionPhase: phaseInfo.phase,
        sessionPhaseLabel: phaseInfo.phaseLabel
      }, sleeve);
      await log({
        time, mode: sleeve.mode, symbol: null, action: "hold", reason,
        price: null, quantity: 0,
        checks: [
          { name: "dailyLoss", passed: ledger.dailyRealizedLoss < dailyLossLimit },
          { name: "maxDrawdown", passed: ledgerDrawdownPercent(ledger) < risk.maxDrawdownPercent }
        ],
        dataAgeMs,
        dataSource,
        sessionPhase: phaseInfo.phase,
        riskGate: haltGate
      }, sleeve);
      sleeve.lastCycleAt = time;
      sleeve.ledger = ledger;
      return;
    }

    resolveActiveMode(sleeve.mode);
    const symbols = uniqueUsSymbols([
      ...markedQuotes.map(quote => quote.symbol),
      ...(funnel.shortlist || []),
      ...ledger.positions.map(position => position.symbol)
    ]);
    const chartBars = loadChartBars(archive, symbols, now, { extendedHours: isExtendedHoursEnabled(risk) });
    const bars = mergeBars(mergeBars(chartBars, sessionBarsFromYahoo), quotesToSampleBars(sleeve.samples));
    const heldSymbols = new Set(ledger.positions.map(position => position.symbol));
    const live = sleeve.executionMode === "browser_live";
    const buyable = quote => !(quote.price < MIN_BUY_PRICE) && (!live || (LIVE_BUY_SOURCES.has(dataSource) && quote.origin !== "yahoo"));
    const tradableQuotes = Array.isArray(quotes?.snapshot?.quotes)
      ? { ...quotes, snapshot: { ...quotes.snapshot, quotes: quotes.snapshot.quotes.filter(quote => heldSymbols.has(quote.symbol) || buyable(quote)) } }
      : quotes;
    const pipeline = runSignalPipeline({
      mode: sleeve.mode,
      quotes: tradableQuotes,
      sessionBars: bars,
      dailyBars,
      positions: ledger.positions,
      policy: risk,
      clock,
      dataFresh,
      regime: lastRegime.regime,
      dataSource,
      funnel
    });
    lastRegime = { regime: pipeline.regime || lastRegime.regime || "neutral", at: lastRegime.at || now };
    const decisions = planned && !paper
      ? [{ action: "hold", symbol: null, reason: `${plannedLabel} yalnızca Paper kovada çalışır` }]
      : pipeline.decisions?.length ? pipeline.decisions : [{ action: "hold", symbol: null, reason: "Mod karar üretmedi" }];
    let lastGate = null;

    for (const raw of decisions) {
      const decision = raw.action ? { ...raw } : signalToDecision(pipeline.topSignal);
      if (isConvictionEnabled(risk) && decision.action === "buy" && isEquityConvictionMode(sleeve.mode) && Number.isFinite(pipeline.topSignal?.score)) {
        decision.score = pipeline.topSignal.score;
        if (Number.isFinite(pipeline.topSignal.stopLoss)) decision.stop = pipeline.topSignal.stopLoss;
      }
      if (decision.action === "buy") {
        const quote = usdQuotes(quotes).find(item => item.symbol === decision.symbol);
        const sameTop = decision.symbol && decision.symbol === pipeline.topSignal?.symbol;
        decision.metrics = { ...(sameTop ? (pipeline.topSignal?.metrics || {}) : {}), ...(decision.metrics || {}) };
        decision.price = Number.isFinite(decision.price)
          ? decision.price
          : (quote?.price ?? (sameTop ? pipeline.topSignal?.entryPrice : null));
        decision.dataFresh = dataFresh;
      }
      if (planned && decision.action === "buy") {
        decision.quantity = monthlySlotQuantity({ cash: ledger.cash, equity: ledgerEquity(ledger), price: decision.price, policy: risk });
        if (!decision.quantity) {
          decision.action = "hold";
          decision.reason = `${plannedLabel} · ${decision.symbol} için yeterli nakit yok`;
        }
      }
      if (decision.action === "hold") ledger = applyTrailingStop(ledger, decision);
      // Only sleeves that reach Atlas pay its order fee.
      const orderFeeUsd = (sleeve.executionMode || "paper") === "paper" ? 0 : policy.liveGuardrails?.feePerOrderUsd;
      // A live buy is shrunk to the live limit instead of being refused at the order step.
      let maxOrderValue = risk.maxOrderValue;
      if (sleeve.executionMode === "browser_live" && decision.action === "buy") {
        maxOrderValue = Math.min(maxOrderValue, policy.liveGuardrails?.maxLiveOrderValue ?? maxOrderValue);
        if (decision.price > 0 && decision.quantity * decision.price > maxOrderValue) {
          decision.quantity = Math.floor(maxOrderValue / decision.price * 1e6) / 1e6;
        }
      }
      let verdict = runRiskGate({ decision, ledger, policy: { ...risk, maxOrderValue, orderFeeUsd }, quotes, clock, regime: pipeline.regime });
      // Real money never buys on a Yahoo price; sells keep working on any source.
      if (verdict.allowed && sleeve.executionMode === "browser_live" && decision.action === "buy"
        && !usdQuotes(tradableQuotes).some(quote => quote.symbol === decision.symbol && quote.origin !== "yahoo" && LIVE_BUY_SOURCES.has(dataSource))) {
        const reason = `Atlas veya Alpaca'dan güncel fiyat yok · ${decision.symbol} canlıda alınmadı`;
        verdict = { ...verdict, allowed: false, decision: "veto", quantity: 0, vetoReasons: [reason], reasons: [reason], neden: reason };
      }
      if (verdict.allowed && decision.action === "buy" && verdict.price < MIN_BUY_PRICE) {
        const reason = `$${MIN_BUY_PRICE} altındaki hisse alınmaz · ${decision.symbol}`;
        verdict = { ...verdict, allowed: false, decision: "veto", quantity: 0, vetoReasons: [reason], reasons: [reason], neden: reason };
      }
      lastGate = verdict;
      if (decision.action === "hold" || !verdict.allowed) {
        await log({
          time, mode: sleeve.mode, symbol: decision.symbol, action: !verdict.allowed && decision.action === "buy" ? "buy" : (decision.action === "hold" || !verdict.allowed ? "hold" : decision.action),
          reason: verdict.allowed ? (decision.reason || "Bekle") : (verdict.vetoReasons[0] || decision.reason || "Risk kapısı veto etti"),
          price: verdict.price, quantity: 0, checks: verdict.checks, dataAgeMs,
          dataSource, sessionPhase: phaseInfo.phase,
          regime: pipeline.regime, signal: pipeline.topSignal, riskGate: verdict,
          conviction: pipeline.conviction
        }, sleeve);
        if (!verdict.allowed && decision.action === "buy") sleeve.lastReason = verdict.vetoReasons[0] || "Risk kapısı veto etti";
        else sleeve.lastReason = decision.reason || "Bekle";
        continue;
      }
      const intent = { stop: monthly ? null : decision.stop ?? verdict.stop, target: decision.target, reason: decision.reason };
      const deferred = (sleeve.executionMode || "paper") !== "paper";
      if (!deferred) {
        const executed = await executor.execute({
          ledger,
          order: {
            side: decision.action,
            symbol: decision.symbol,
            quantity: verdict.quantity,
            price: verdict.price,
            ...intent,
            time
          }
        });
        ledger = executed.ledger;
      }
      const browserFill = await enqueueBrowserOrder(sleeve, {
        side: decision.action,
        symbol: decision.symbol,
        quantity: verdict.quantity,
        price: verdict.price,
        ...intent
      });
      const liveNote = live ? "Canlı emir gerçekleşme bekliyor · " : "";
      sleeve.lastReason = browserFill?.blocked ? browserFill.neden : `${liveNote}${decision.reason}`;
      await log({
        time, mode: sleeve.mode, symbol: decision.symbol, action: deferred && browserFill?.blocked ? "hold" : decision.action,
        reason: browserFill?.blocked ? browserFill.neden : `${liveNote}${decision.reason}`, price: verdict.price, quantity: verdict.quantity,
        checks: verdict.checks, dataAgeMs,
        dataSource, sessionPhase: phaseInfo.phase,
        regime: pipeline.regime, signal: pipeline.topSignal, riskGate: verdict,
        conviction: pipeline.conviction
      }, sleeve);
    }

    await persistPipeline({
      ...pipeline,
      conviction: publicConvictionSummary(pipeline.conviction, { policy: risk, openPositions: ledger.positions.length }),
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
    }, sleeve);

    sleeve.lastSnapshotAt = capturedAt;
    sleeve.lastCycleAt = time;
    sleeve.ledger = ledger;
  }

  async function cycle({ force = false, sleeveId } = {}) {
    await ready;
    const targets = sleeveId
      ? [getSleeve(sleeveId)].filter(sleeve => force || sleeve.running)
      : force
        ? [activeSleeve()]
        : sleeves.filter(sleeve => sleeve.running);
    if ((!targets.length && !force) || runningCycle) return statusPayload();
    if (!targets.length) return statusPayload();
    runningCycle = true;
    const now = nowFn();
    const time = new Date(now).toISOString();
    try {
      await reconcileLiveFills();
      await settleLiveFills();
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

      let portfolioSnapshot = { connected: false, snapshot: null };
      try { portfolioSnapshot = await readPortfolio(); } catch { portfolioSnapshot = { connected: false, snapshot: null }; }
      const portfolioSymbols = usSymbolsFromPortfolio(portfolioSnapshot?.snapshot || portfolioSnapshot);
      const watchlistSymbols = usSymbolsFromQuotes(atlasQuotes);
      const localHistory = await reader("daily-history.json", {});

      const funnels = {};
      // Yahoo serves a limited number of symbols per cycle, so open positions come first: without a price no stop can fire.
      const liveSymbols = targets.flatMap(sleeve => sleeve.ledger.positions.map(position => position.symbol));
      for (const sleeve of targets) {
        funnels[sleeve.id] = await screenSleeve(sleeve, { portfolioSymbols, watchlistSymbols, localHistory, clock });
      }
      // The planned lists are short; they go ahead of the longer scan lists.
      const isPlanned = sleeve => ["monthly_strength", "trend_club"].includes(sleeve.mode);
      for (const sleeve of [...targets.filter(isPlanned), ...targets.filter(item => !isPlanned(item))]) {
        liveSymbols.push(...(funnels[sleeve.id].shortlist || []));
      }

      const live = await loadLiveQuotesFor(uniqueUsSymbols(liveSymbols), atlasQuotes, now);
      lastDataSource = live.dataSource;
      lastAtlasQuotes = atlasQuotes;
      lastFallbackReason = atlasFallbackReason(atlasQuotes, live.dataSource);
      const dataAgeMs = Number.isFinite(live.quotes?.ageMs) ? live.quotes.ageMs : null;
      const markedSymbols = uniqueUsSymbols([
        ...usdQuotes(live.quotes).map(quote => quote.symbol),
        ...liveSymbols
      ]);
      const archive = await reader("atlas-chart-history.json", []);
      const dailyBars = await loadDailyHistories(markedSymbols);
      if (now - lastRegime.at > 60_000) {
        try {
          lastRegime = { ...classifyMarketRegime({ benchmarkBars: { SPY: dailyBars.SPY, QQQ: dailyBars.QQQ }, fallbackBars: dailyBars }), at: now };
        } catch {
          lastRegime = { regime: lastRegime.regime || "neutral", at: now };
        }
      }

      const shared = {
        now, time, atlasQuotes, phaseInfo, clock, clockNow, session,
        quotes: live.quotes,
        dataSource: live.dataSource,
        dataFresh: live.dataFresh,
        sessionBarsFromYahoo: live.sessionBarsFromYahoo,
        dataAgeMs,
        archive,
        dailyBars
      };

      for (const sleeve of targets) {
        try {
          await cycleSleeve(sleeve, { ...shared, funnel: funnels[sleeve.id] });
        } catch (error) {
          sleeve.lastReason = String(error?.message || "Bot döngü hatası").slice(0, 150);
          await log({
            time, mode: sleeve.mode, symbol: null, action: "hold",
            reason: sleeve.lastReason, price: null, quantity: 0,
            checks: [{ name: "cycle", passed: false }], dataAgeMs: null
          }, sleeve);
        }
      }
      // Fills reported while this cycle was running are applied now that sleeve ledgers are written back.
      await settleLiveFills();
      await persist();
      return statusPayload();
    } catch (error) {
      const sleeve = activeSleeve();
      sleeve.lastReason = String(error?.message || "Bot döngü hatası").slice(0, 150);
      await log({
        time, mode: sleeve.mode, symbol: null, action: "hold",
        reason: sleeve.lastReason, price: null, quantity: 0,
        checks: [{ name: "cycle", passed: false }], dataAgeMs: null
      }, sleeve);
      await persist();
      return statusPayload();
    } finally {
      runningCycle = false;
    }
  }

  function pipelineView(sleeve, risk) {
    const lastPipeline = sleeve.lastPipeline;
    if (!lastPipeline) return null;
    return {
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
      conviction: publicConvictionSummary(lastPipeline.conviction, { policy: risk, openPositions: sleeve.ledger.positions.length }),
      generatedAt: lastPipeline.generatedAt || null,
      dataSource: lastPipeline.dataSource || lastDataSource,
      dataSourceLabel: lastPipeline.dataSourceLabel || dataSourceLabel(lastPipeline.dataSource || lastDataSource),
      sessionPhase: lastPipeline.sessionPhase || lastSessionPhase,
      sessionPhaseLabel: lastPipeline.sessionPhaseLabel || marketPhase(new Date(nowFn())).phaseLabel,
      dataFresh: lastPipeline.dataFresh !== false,
      atlasAgeMs: lastPipeline.atlasAgeMs ?? (Number.isFinite(lastAtlasQuotes?.ageMs) ? lastAtlasQuotes.ageMs : null),
      fallbackReason: lastPipeline.fallbackReason || lastFallbackReason
    };
  }

  function statusSync() {
    const sleeve = activeSleeve();
    const risk = sleevePolicy(policy, sleeve);
    const mode = getStrategyMode(sleeve.mode);
    const lastPipeline = sleeve.lastPipeline;
    return {
      running: sleeve.running,
      mode: sleeve.mode,
      modeLabel: mode?.label || sleeve.mode,
      modes: listStrategyModes(),
      priorityModes: listPriorityModes(),
      pipeline: pipelineView(sleeve, risk),
      conviction: isConvictionEnabled(risk)
        ? (lastPipeline?.conviction
          ? publicConvictionSummary(lastPipeline.conviction, { policy: risk, openPositions: sleeve.ledger.positions.length })
          : publicConvictionSummary(null, { policy: risk, openPositions: sleeve.ledger.positions.length }))
        : bypassedConvictionSummary({ policy: risk, openPositions: sleeve.ledger.positions.length }),
      killSwitch: policy.killSwitch,
      lastReason: sleeve.lastReason,
      lastCycleAt: sleeve.lastCycleAt,
      startedAt: sleeve.startedAt,
      execution: "paper",
      liveExecution: "locked",
      liveLocked: true,
      badge: "CANLI · kilitli",
      executor: describeExecutors(),
      executionMode: sleeve.executionMode || "paper",
      liveGuardrails: { ...(policy.liveGuardrails || {}) },
      orderPanel: publicOrderPanelSchema(orderPanelSchema),
      browserOrders: orderQueue.recent(12),
      policy: publicRiskPolicy(risk),
      regime: lastRegime.regime || "neutral",
      dataSource: lastPipeline?.dataSource || lastDataSource,
      dataSourceLabel: lastPipeline?.dataSourceLabel || dataSourceLabel(lastPipeline?.dataSource || lastDataSource),
      atlasAgeMs: Number.isFinite(lastAtlasQuotes?.ageMs) ? lastAtlasQuotes.ageMs : (lastPipeline?.atlasAgeMs ?? null),
      atlasMaxAgeMs: ATLAS_QUOTE_MAX_AGE_MS,
      fallbackReason: lastFallbackReason,
      sessionPhase: lastPipeline?.sessionPhase || lastSessionPhase || marketPhase(new Date(nowFn())).phase,
      sessionPhaseLabel: lastPipeline?.sessionPhaseLabel || marketPhase(new Date(nowFn())).phaseLabel,
      extendedHoursEnabled: isExtendedHoursEnabled(risk),
      ledger: publicLedger(sleeve.ledger, risk),
      qualification: evaluatePaperQualification({ ledger: sleeve.ledger, policy: risk, thresholds: qualificationThresholds }),
      sleeves: sleeves.map(item => publicSleeve(item, policy)),
      activeSleeveId,
      combined: combinedSleeveTotals(sleeves, policy)
    };
  }

  async function loadPortfolioSafe() {
    try {
      return await readPortfolio();
    } catch {
      return { connected: false, stale: false, snapshot: null };
    }
  }

  async function loadQuotesSafe() {
    try {
      return await loadQuotes();
    } catch {
      return { connected: false, stale: true, snapshot: null };
    }
  }

  function unwrapSnapshot(portfolio) {
    if (portfolio?.snapshot && typeof portfolio.snapshot === "object") return portfolio.snapshot;
    if (Array.isArray(portfolio?.positions)) return portfolio;
    return null;
  }

  async function persistPerformanceSeries({ sleeves, combined, portfolio, now }) {
    const snapshot = unwrapSnapshot(portfolio);
    const freshness = snapshot ? evaluateSnapshotFreshness(snapshot, now, ATLAS_QUOTE_MAX_AGE_MS) : { stale: true };
    const next = recordPerformanceSeries(performanceSeries, {
      sleeves,
      combined,
      portfolioSnapshot: snapshot,
      portfolioFresh: Boolean(snapshot) && portfolio?.stale !== true && freshness.stale !== true,
      now
    });
    const changed = JSON.stringify(next) !== JSON.stringify(performanceSeries);
    performanceSeries = next;
    if (changed) await writer(PERFORMANCE_SERIES_FILE, performanceSeries);
    return performanceSeries;
  }

  const comparisonHistoryCache = { key: "", expires: 0, data: {} };
  const comparisonHourlyCache = { key: "", expires: 0, data: {} };
  const COMPARISON_HISTORY_TTL_MS = 12 * 60_000;

  function barsFromSaved(entry) {
    if (Array.isArray(entry)) return entry;
    if (Array.isArray(entry?.bars)) return entry.bars;
    return [];
  }

  async function loadComparisonHistory(symbols) {
    const needed = uniqueUsSymbols(symbols).slice(0, 40);
    const key = needed.slice().sort().join(",");
    const now = nowFn();
    if (comparisonHistoryCache.key === key && comparisonHistoryCache.expires > now) {
      return comparisonHistoryCache.data;
    }
    const local = await reader("daily-history.json", {});
    const histories = {};
    const missing = [];
    for (const symbol of needed) {
      const saved = barsFromSaved(local?.[symbol]);
      if (saved.length >= 2) histories[symbol] = saved;
      else missing.push(symbol);
    }
    const limit = 6;
    let index = 0;
    async function worker() {
      while (index < missing.length) {
        const current = index;
        index += 1;
        const symbol = missing[current];
        try {
          const pending = Promise.resolve(loadBars(symbol, "US"));
          const timeout = new Promise(resolve => setTimeout(() => resolve(null), 6000));
          const bars = await Promise.race([pending, timeout]);
          if (Array.isArray(bars) && bars.length >= 2) histories[symbol] = bars;
        } catch {
          // Yahoo yoksa yerel geçmiş veya günlük K/Z yedeğine düşülür.
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, missing.length) || 0 }, () => worker()));
    comparisonHistoryCache.key = key;
    comparisonHistoryCache.expires = now + COMPARISON_HISTORY_TTL_MS;
    comparisonHistoryCache.data = histories;
    return histories;
  }

  async function loadComparisonHourly(symbols) {
    const needed = uniqueUsSymbols(symbols).slice(0, 40);
    const key = needed.slice().sort().join(",");
    const now = nowFn();
    if (comparisonHourlyCache.key === key && comparisonHourlyCache.expires > now) {
      return comparisonHourlyCache.data;
    }
    const histories = {};
    const limit = 6;
    let index = 0;
    async function worker() {
      while (index < needed.length) {
        const current = index;
        index += 1;
        const symbol = needed[current];
        try {
          const pending = Promise.resolve(loadHourly(symbol, "US"));
          const timeout = new Promise(resolve => setTimeout(() => resolve(null), 6000));
          const bars = await Promise.race([pending, timeout]);
          if (Array.isArray(bars) && bars.length >= 2) histories[symbol] = bars;
        } catch {
          // Yahoo saatlik yoksa günlük K/Z yedeğine düşülür.
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, needed.length) || 0 }, () => worker()));
    comparisonHourlyCache.key = key;
    comparisonHourlyCache.expires = now + COMPARISON_HISTORY_TTL_MS;
    comparisonHourlyCache.data = histories;
    return histories;
  }

  async function comparisonPayload(period = DEFAULT_PERFORMANCE_PERIOD) {
    const spec = resolvePerformancePeriod(period);
    const base = statusSync();
    const portfolio = await loadPortfolioSafe();
    const quotes = await loadQuotesSafe();
    const snapshot = unwrapSnapshot(portfolio);
    const usdSymbols = (Array.isArray(snapshot?.positions) ? snapshot.positions : [])
      .filter(position => position?.currency === "USD")
      .map(position => position.symbol);
    const botSymbols = (Array.isArray(base.sleeves) ? base.sleeves : [])
      .flatMap(sleeve => (Array.isArray(sleeve.positions) ? sleeve.positions : []).map(position => position?.symbol))
      .filter(Boolean);
    const comparisonSymbols = [...usdSymbols, ...botSymbols];
    const dailyHistory = spec.allowWeightedFallback || spec.id === "24h" || spec.id === "1d"
      ? await loadComparisonHistory(comparisonSymbols)
      : await reader("daily-history.json", {});
    const hourlyHistory = spec.id === "24h" || spec.id === "1d"
      ? await loadComparisonHourly(comparisonSymbols)
      : {};
    const now = nowFn();
    const series = await persistPerformanceSeries({
      sleeves: base.sleeves,
      combined: base.combined,
      portfolio,
      now
    });
    return compareBotToPortfolio({
      sleeves: base.sleeves,
      activeSleeveId: base.activeSleeveId,
      combined: base.combined,
      portfolio,
      now,
      period: spec.id,
      series,
      quotes,
      dailyHistory,
      hourlyHistory
    });
  }

  async function statusPayload() {
    const base = statusSync();
    const portfolioComparison = await comparisonPayload(DEFAULT_PERFORMANCE_PERIOD);
    return {
      ...base,
      portfolioComparison,
      performancePeriod: {
        default: DEFAULT_PERFORMANCE_PERIOD,
        selected: portfolioComparison.period,
        label: portfolioComparison.periodLabel
      }
    };
  }

  const timer = enabledTimer ? setInterval(() => { cycle().catch(() => {}); }, intervalMs) : null;
  timer?.unref();

  async function startSleeve(id) {
    const sleeve = resolveSleeve(id);
    resolveExecutor(executorId);
    sleeve.running = true;
    sleeve.startedAt = new Date(nowFn()).toISOString();
    sleeve.lastReason = "Bot çalışıyor";
    await persist();
    await cycle({ force: true, sleeveId: sleeve.id });
    return statusPayload();
  }

  async function stopSleeve(id) {
    const sleeve = resolveSleeve(id);
    sleeve.running = false;
    sleeve.lastReason = "Bot durdu";
    await persist();
    return statusPayload();
  }

  async function resetSleevePaper(id) {
    const sleeve = resolveSleeve(id);
    const risk = sleevePolicy(policy, sleeve);
    sleeve.ledger = createPaperLedger(risk);
    const time = new Date(nowFn()).toISOString();
    sleeve.lastReason = "Paper defteri mevcut sermaye ile sıfırlandı";
    await log({
      time,
      mode: sleeve.mode,
      symbol: null,
      action: "hold",
      reason: "Paper defteri mevcut sermaye ile sıfırlandı",
      price: null,
      quantity: 0,
      checks: [{ name: "paperReset", passed: true }]
    }, sleeve);
    await persist();
    return statusPayload();
  }

  return {
    ready: () => ready,
    cycle,
    async runCycle(body = {}) {
      await ready;
      const status = await cycle({ force: true, sleeveId: body.sleeveId });
      const sleeve = resolveSleeve(body.sleeveId);
      return {
        ...status,
        pipeline: sleeve.lastPipeline,
        trace: sleeve.lastPipeline,
        execution: "paper",
        liveExecution: "locked"
      };
    },
    async status() { await ready; return statusPayload(); },
    async performance(period = DEFAULT_PERFORMANCE_PERIOD) {
      await ready;
      const status = statusSync();
      const portfolioComparison = await comparisonPayload(period);
      return {
        execution: "paper",
        liveExecution: "locked",
        liveLocked: true,
        activeSleeveId: status.activeSleeveId,
        combined: status.combined,
        period: portfolioComparison.period,
        periodLabel: portfolioComparison.periodLabel,
        sleeves: status.sleeves.map(sleeve => ({
          id: sleeve.id,
          name: sleeve.name,
          mode: sleeve.mode,
          modeLabel: sleeve.modeLabel,
          capital: sleeve.capital,
          equity: sleeve.equity,
          pnl: sleeve.pnl,
          positionCount: sleeve.positionCount,
          tradeCount: sleeve.tradeCount
        })),
        portfolioComparison
      };
    },
    async listSleeves() {
      await ready;
      return {
        execution: "paper",
        liveExecution: "locked",
        liveLocked: true,
        activeSleeveId,
        sleeves: sleeves.map(item => publicSleeve(item, policy)),
        combined: combinedSleeveTotals(sleeves, policy)
      };
    },
    async getPolicy() { await ready; return publicRiskPolicy(sleevePolicy(policy, activeSleeve())); },
    async putPolicy(body = {}) {
      await ready;
      const sleeve = resolveSleeve(body.sleeveId);
      const current = sleevePolicy(policy, sleeve);
      const next = normalizeRiskPolicy(body, { partial: true, current });
      if (policy.killSwitch && next.killSwitch === false && body.killSwitch !== false) next.killSwitch = true;
      if (next.capital !== sleeve.ledger.capital) {
        const updated = applySleeveCapital(sleeve, next.capital, policy);
        sleeve.ledger = updated.ledger;
        sleeve.capital = updated.capital;
      } else {
        sleeve.capital = next.capital;
      }
      sleeve.maxOrderValue = Math.min(next.maxOrderValue, sleeve.capital);
      policy = { ...next, capital: sleeve.id === activeSleeveId ? sleeve.capital : policy.capital, maxOrderValue: sleeve.id === activeSleeveId ? sleeve.maxOrderValue : policy.maxOrderValue };
      if (sleeve.id === activeSleeveId) syncPolicyFromSleeve(sleeve);
      await persist();
      return publicRiskPolicy(sleevePolicy(policy, activeSleeve()));
    },
    async setMode(id, sleeveId) {
      await ready;
      const sleeve = resolveSleeve(sleeveId);
      const mode = resolveActiveMode(id);
      assertModeExecution(mode.id, sleeve.executionMode || "paper");
      sleeve.mode = mode.id;
      await persist();
      return statusPayload();
    },
    async selectSleeve(id) {
      await ready;
      const sleeve = getSleeve(id);
      activeSleeveId = sleeve.id;
      syncPolicyFromSleeve(sleeve);
      await persist();
      return statusPayload();
    },
    async createSleeve(body = {}) {
      await ready;
      if (sleeves.length >= MAX_SLEEVES) throw new Error(`En fazla ${MAX_SLEEVES} paralel kova çalıştırılabilir`);
      const mode = resolveActiveMode(body.mode || "day");
      const capital = Number(body.capital);
      if (!Number.isFinite(capital) || capital <= 0) throw new Error("Kova sermayesi pozitif olmalıdır");
      const id = nextSleeveId(sleeves);
      const name = String(body.name || defaultSleeveName(sleeveIndex(id) || sleeves.length + 1)).slice(0, 40);
      const maxOrderValue = Number.isFinite(Number(body.maxOrderValue)) && Number(body.maxOrderValue) > 0
        ? Math.min(Number(body.maxOrderValue), capital)
        : defaultMaxOrderValue(capital, policy.maxOrderValue);
      const sleeve = createSleeve({
        id,
        name,
        mode: mode.id,
        capital,
        maxOrderValue,
        ledger: createPaperLedger({ ...policy, capital, maxOrderValue })
      }, policy);
      sleeves.push(sleeve);
      await persist();
      return statusPayload();
    },
    async updateSleeve(id, body = {}) {
      await ready;
      const sleeve = getSleeve(id);
      assertModeExecution(body.mode || sleeve.mode, normalizeExecutionMode(body.executionMode, sleeve.executionMode || "paper"));
      if (typeof body.name === "string" && body.name.trim()) sleeve.name = body.name.trim().slice(0, 40);
      if (body.mode) sleeve.mode = resolveActiveMode(body.mode).id;
      if (body.capital !== undefined) {
        const updated = applySleeveCapital(sleeve, body.capital, policy);
        sleeve.ledger = updated.ledger;
        sleeve.capital = updated.capital;
        sleeve.maxOrderValue = updated.maxOrderValue;
      }
      if (body.maxOrderValue !== undefined) {
        const next = Number(body.maxOrderValue);
        if (!Number.isFinite(next) || next <= 0) throw new Error("Emir üst sınırı pozitif olmalıdır");
        if (next > sleeve.capital) throw new Error("Emir üst sınırı sermayeden büyük olamaz");
        sleeve.maxOrderValue = next;
      }
      if (body.executionMode !== undefined) {
        const nextMode = normalizeExecutionMode(body.executionMode, sleeve.executionMode || "paper");
        if (nextMode === "browser_live") {
          if (sleeve.executionMode !== "browser_live" && sleeve.ledger.positions.length) {
            throw new Error("Kovada açık paper pozisyon var · Tarayıcı Canlı için defteri sıfırlayın veya boş kova açın");
          }
          const otherLive = sleeves.find(item => item.id !== sleeve.id && item.executionMode === "browser_live");
          if (otherLive) throw new Error("Aynı anda yalnızca 1 kova Tarayıcı Canlı olabilir");
          if (policy.liveGuardrails?.requireDomCalibration !== false && !orderPanelSchema?.calibrated) {
            throw new Error("DOM kalibrasyonu yok · Tarayıcı Canlı açılamaz");
          }
        }
        sleeve.executionMode = nextMode;
      }
      if (sleeve.id === activeSleeveId) syncPolicyFromSleeve(sleeve);
      await persist();
      return statusPayload();
    },
    async deleteSleeve(id) {
      await ready;
      if (sleeves.length <= 1) throw new Error("Son kova silinemez");
      const sleeve = getSleeve(id);
      if (sleeve.running) throw new Error("Çalışan kova silinemez · önce durdurun");
      sleeves = sleeves.filter(item => item.id !== id);
      if (activeSleeveId === id) activeSleeveId = sleeves[0].id;
      syncPolicyFromSleeve();
      await persist();
      return statusPayload();
    },
    async start(body = {}) {
      await ready;
      return startSleeve(body.sleeveId);
    },
    async stop(body = {}) {
      await ready;
      return stopSleeve(body.sleeveId);
    },
    async startSleeveById(id) { await ready; return startSleeve(id); },
    async stopSleeveById(id) { await ready; return stopSleeve(id); },
    async setKillSwitch({ enabled, closePositions = false } = {}) {
      await ready;
      if (typeof enabled !== "boolean") throw new Error("Kill Switch yalnızca açık veya kapalı olabilir");
      policy = { ...policy, killSwitch: enabled };
      if (enabled) {
        await orderQueue.cancelOpen("Kill Switch açık · bekleyen tarayıcı emirleri iptal edildi");
        for (const sleeve of sleeves) {
          sleeve.running = false;
          sleeve.lastReason = "Kill Switch açık · yeni giriş yok";
        }
      }
      if (enabled && closePositions) {
        const atlasQuotes = await loadQuotes();
        const allSymbols = uniqueUsSymbols(sleeves.flatMap(sleeve => sleeve.ledger.positions.map(position => position.symbol)));
        let quotes = atlasQuotes;
        if (!atlasQuotesFresh(atlasQuotes)) {
          const yahoo = await loadExtendedHoursMarket(allSymbols, {
            now: nowFn(),
            ...(typeof loadIntraday === "function" ? { loadIntraday } : {})
          });
          if (yahoo?.connected && yahoo.quotes?.length) {
            quotes = { connected: true, stale: yahoo.stale === true, ageMs: yahoo.ageMs, dataSource: "yahoo-extended", snapshot: yahoo.snapshot };
          }
        }
        const time = new Date(nowFn()).toISOString();
        for (const sleeve of sleeves) {
          if (sleeve.executionMode === "browser_live") {
            // Real holdings cannot be closed from the ledger; leave them recorded.
            if (sleeve.ledger.positions.length) sleeve.lastReason = "Kill Switch açık · canlı pozisyonları Atlas'tan elle kapatın";
            continue;
          }
          for (const position of [...sleeve.ledger.positions]) {
            const quote = usdQuotes(quotes).find(item => item.symbol === position.symbol);
            const price = quote?.price || position.lastPrice;
            if (!(price > 0)) continue;
            sleeve.ledger = closeLedgerPosition(sleeve.ledger, position.symbol, price, "Kill Switch · paper pozisyon kapatıldı", time);
            await log({
              time, mode: sleeve.mode, symbol: position.symbol, action: "sell",
              reason: "Kill Switch · açık paper pozisyon kapatıldı",
              price, quantity: position.quantity,
              checks: [{ name: "killSwitch", passed: false }],
              dataAgeMs: quotes?.ageMs ?? null
            }, sleeve);
          }
        }
      }
      await persist();
      const sleeve = activeSleeve();
      return { killSwitch: policy.killSwitch, closedPositions: Boolean(enabled && closePositions), ledger: publicLedger(sleeve.ledger, sleevePolicy(policy, sleeve)) };
    },
    async decisions(limit = 100, sleeveId) {
      await ready;
      return { execution: "paper", decisions: await readDecisions({ directory, limit, sleeveId: sleeveId || activeSleeveId }) };
    },
    async postmortem() {
      await ready;
      const quotes = await loadQuotes();
      return buildPostmortem({ quotes, directory, reader, writer });
    },
    async getLedger(sleeveId) {
      await ready;
      const sleeve = resolveSleeve(sleeveId);
      return publicLedger(sleeve.ledger, sleevePolicy(policy, sleeve));
    },
    async resetPaper(body = {}) {
      await ready;
      return resetSleevePaper(body.sleeveId);
    },
    async resetSleevePaperById(id) {
      await ready;
      return resetSleevePaper(id);
    },
    async backtest({ mode, symbol } = {}) {
      await ready;
      const sleeve = activeSleeve();
      const requestedMode = mode || sleeve.mode || "swing";
      resolveActiveMode(requestedMode);
      const requestedSymbol = String(symbol || "SPY").trim().toUpperCase();
      const dailyBars = await loadDailyHistories(backtestUniverse(requestedSymbol));
      const liveLedgerBefore = JSON.stringify(sleeves.map(item => item.ledger));
      const result = await runPaperBacktest({
        mode: requestedMode,
        symbol: requestedSymbol,
        dailyBars,
        policy: sleevePolicy(policy, sleeve)
      });
      if (JSON.stringify(sleeves.map(item => item.ledger)) !== liveLedgerBefore) {
        throw new Error("Paper backtest canlı defteri değiştirmemelidir");
      }
      await writer(PAPER_BACKTEST_FILE, result);
      return result;
    },
    async qualification() {
      await ready;
      const sleeve = activeSleeve();
      return evaluatePaperQualification({ ledger: sleeve.ledger, policy: sleevePolicy(policy, sleeve), thresholds: qualificationThresholds });
    },
    async setQualificationThresholds(body = {}) {
      await ready;
      qualificationThresholds = { ...qualificationThresholds, ...body };
      const sleeve = activeSleeve();
      const report = evaluatePaperQualification({ ledger: sleeve.ledger, policy: sleevePolicy(policy, sleeve), thresholds: qualificationThresholds });
      qualificationThresholds = report.thresholds;
      await persist();
      return report;
    },
    async selectExecutor(id) {
      await ready;
      resolveExecutor(id);
      executorId = "paper";
      await persist();
      return describeExecutors();
    },
    async getOrderPanelSchema() {
      await ready;
      orderPanelSchema = await loadOrderPanelSchema(reader);
      return publicOrderPanelSchema(orderPanelSchema);
    },
    async saveOrderPanelSchema(body = {}) {
      await ready;
      if (body.requestProbe === true && !Array.isArray(body.candidates) && body.selectors === undefined && body.confirmed === undefined) {
        orderPanelSchema = await saveOrderPanelSchema({ probeRequested: true }, writer, reader);
        return publicOrderPanelSchema(orderPanelSchema);
      }
      orderPanelSchema = await saveOrderPanelSchema({ ...body, probeRequested: body.probeRequested === true }, writer, reader);
      return publicOrderPanelSchema(orderPanelSchema);
    },
    async listBrowserOrders(limit = 40) {
      await ready;
      // The extension polls this list, so fills are confirmed even while no sleeve is running.
      await reconcileLiveFills();
      if (!runningCycle && await settleLiveFills()) await persist();
      const orders = await orderQueue.list({ limit });
      return {
        killSwitch: policy.killSwitch,
        pending: orders.filter(item => item.status === "pending").length,
        claimed: orders.filter(item => item.status === "claimed").length,
        orders
      };
    },
    async claimBrowserOrder() {
      await ready;
      if (policy.killSwitch) throw new Error("Kill Switch açık · tarayıcı emri alınamaz");
      const order = await orderQueue.claim();
      if (!order) return { order: null, schema: publicOrderPanelSchema(orderPanelSchema) };
      return { order, schema: publicOrderPanelSchema(orderPanelSchema) };
    },
    async reportBrowserOrder(clientOrderId, body = {}) {
      await ready;
      const order = await orderQueue.report(clientOrderId, body);
      // A running cycle holds a copy of the ledger; it settles this fill itself when it finishes.
      if (!runningCycle && await settleLiveFills()) await persist();
      return order;
    },
    async confirmFromNotifications(clientOrderId, body = {}) {
      await ready;
      await reconcileLiveFills();
      const order = orderQueue.unresolvedLive().find(item => item.clientOrderId === clientOrderId);
      const confirmed = notificationConfirmsFill(order, body.texts)
        && await orderQueue.noteEvidence(clientOrderId, { notified: true });
      if (!runningCycle && await settleLiveFills()) await persist();
      return { confirmed };
    },
    async resolveBrowserOrder(clientOrderId, body = {}) {
      await ready;
      const order = await orderQueue.resolve(clientOrderId, body.outcome);
      if (!runningCycle && await settleLiveFills()) await persist();
      return { order };
    },
    async sendCryptoDryRun({ symbol, side, notionalUsd, expectedPrice, maxSlippagePercent }) {
      await ready;
      if (policy.killSwitch) throw new Error("Kill Switch açık · Dry-Run emri gönderilemez");
      return (await orderQueue.enqueue({
        sleeveId: "crypto", mode: "browser_dry_run", assetClass: "crypto", symbol, side, notionalUsd,
        quantity: notionalUsd / expectedPrice, expectedPrice, maxSlippagePercent,
        expiresAt: new Date(nowFn() + CRYPTO_DRY_RUN_TTL_MS).toISOString()
      })).order;
    },
    async cryptoDryRuns(limit = 10) {
      await ready;
      return (await orderQueue.list({ limit: 200 })).filter(order => order.assetClass === "crypto").slice(0, limit)
        .map(({ createdAt, symbol, side, notionalUsd, status, reason }) => ({ createdAt, symbol, side, notionalUsd, status, reason }));
    },
    async testDryRun(body = {}) {
      await ready;
      if (policy.killSwitch) throw new Error("Kill Switch açık · Dry-Run test emri gönderilemez");
      const sleeve = resolveSleeve(body.sleeveId);
      const symbol = String(body.symbol || "SPY").trim().toUpperCase();
      const side = body.side === "sell" ? "sell" : "buy";
      const notionalUsd = Number(body.notionalUsd ?? body.amount ?? 5);
      if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) throw new Error("Dry-Run tutarı pozitif olmalıdır");
      const quotes = await loadQuotes();
      const quote = (quotes?.snapshot?.quotes || []).find(item => item.symbol === symbol);
      const expectedPrice = Number(body.expectedPrice ?? quote?.price);
      if (!(expectedPrice > 0)) throw new Error("Dry-Run için görünür veya beklenen fiyat gerekli");
      const queued = await orderQueue.enqueue({
        sleeveId: sleeve.id,
        mode: "browser_dry_run",
        symbol,
        side,
        notionalUsd,
        quantity: notionalUsd / expectedPrice,
        expectedPrice,
        maxSlippagePercent: policy.liveGuardrails?.maxSlippagePercent ?? 0.5
      });
      return queued.order;
    },
    stopTimer() { if (timer) clearInterval(timer); }
  };
}
