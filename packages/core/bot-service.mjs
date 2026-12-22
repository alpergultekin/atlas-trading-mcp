import { atlasObservations, regularAtlasBars } from "./atlas-observations.mjs";
import { appendDecision, readDecisions } from "./decision-log.mjs";
import { evaluateProtectiveExits, evaluateRisk } from "./evaluate-risk.mjs";
import { describeExecutors, resolveExecutor } from "./executors.mjs";
import { preserveLegacyPaperFiles } from "./legacy-paper.mjs";
import { getStrategyMode, listStrategyModes, resolveActiveMode } from "./modes/index.mjs";
import { mergeBars, quotesToSampleBars } from "./modes/samples.mjs";
import { usdQuotes } from "./modes/contract.mjs";
import {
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
import { marketClock, marketSession, readResearchFile, writeResearchFile } from "./research-schedule.mjs";
import { DEFAULT_RISK_POLICY, loadRiskPolicy, publicRiskPolicy, saveRiskPolicy, normalizeRiskPolicy } from "./risk-policy.mjs";
import { loadDailyBars } from "./market-history.mjs";
import { classifyMarketRegime } from "./stock-screener.mjs";
import { getDataDirectory } from "./storage-path.mjs";
import { buildPostmortem } from "./postmortem-service.mjs";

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
    startedAt: null
  };
}

function loadChartBars(archive, symbols, now) {
  const bars = {};
  for (const symbol of symbols) {
    try {
      const observations = atlasObservations(archive, symbol, now);
      const regular = regularAtlasBars(observations, 5, now);
      if (regular.length) {
        bars[symbol] = regular.map(bar => ({
          ...bar,
          minute: marketClock(new Date(bar.time)).minute
        }));
      }
    } catch {
      // Chart history is optional; quote samples remain the fallback.
    }
  }
  return bars;
}

export function createBotService({
  enabledTimer = false,
  loadQuotes = async () => ({ connected: false, stale: true, ageMs: null, snapshot: null }),
  reader = readResearchFile,
  writer = writeResearchFile,
  directory = getDataDirectory(),
  intervalMs = 10_000,
  nowFn = () => Date.now(),
  loadBars = loadDailyBars
} = {}) {
  let policy = { ...DEFAULT_RISK_POLICY, allowedSymbols: [] };
  let ledger = createPaperLedger(policy);
  let state = defaultState();
  let qualificationThresholds = { ...DEFAULT_QUALIFICATION };
  let runningCycle = false;
  let ready = null;
  let lastRegime = { regime: "neutral", at: 0 };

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
    }
    const savedThresholds = await reader("paper-qualification.json", null);
    if (savedThresholds) {
      try { qualificationThresholds = { ...DEFAULT_QUALIFICATION, ...savedThresholds }; } catch { /* keep defaults */ }
    }
    if (!(await reader(PAPER_LEDGER_FILE, null))) await writer(PAPER_LEDGER_FILE, ledger);
    if (!(await reader("risk-policy.json", null))) await writer("risk-policy.json", { schema: "atlas.risk-policy.v1", ...policy });
  })();

  async function log(entry) {
    return appendDecision({ ...entry, mode: entry.mode || state.mode, execution: "paper" }, { directory });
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
      const quotes = await loadQuotes();
      const clockNow = marketClock(new Date(now));
      const session = marketSession(clockNow.date);
      const clock = { ...clockNow, early: session.early, now, sessionOpen: session.open };
      ledger = rollLedgerDay(ledger, clockNow);
      if (session.open && clockNow.minute >= 570) ledger = recordLedgerSession(ledger, clockNow.date);

      const fresh = Boolean(quotes?.connected) && quotes?.stale !== true;
      const dataAgeMs = Number.isFinite(quotes?.ageMs) ? quotes.ageMs : null;
      if (!fresh) {
        ledger.dataGaps += 1;
        ledger.blockedEntriesOnStaleData += 1;
        state.lastReason = "Veri eski · yeni giriş yok";
        state.lastCycleAt = time;
        await log({
          time, mode: state.mode, symbol: null, action: "hold",
          reason: "Veri eski veya yok · yeni giriş yok",
          price: null, quantity: 0,
          checks: [{ name: "dataFreshness", passed: false }],
          dataAgeMs
        });
        await persist();
        return statusSync();
      }

      const capturedAt = quotes.snapshot?.capturedAt || time;
      rememberSamples(quotes, capturedAt);
      const markedQuotes = usdQuotes(quotes);
      ledger = markLedgerToMarket(ledger, markedQuotes);

      const executor = resolveExecutor("paper");
      const exits = evaluateProtectiveExits({ ledger, policy, quotes });
      for (const exit of exits) {
        const verdict = evaluateRisk({ decision: exit, ledger, policy, quotes, clock });
        if (!verdict.allowed) {
          await log({
            time, mode: state.mode, symbol: exit.symbol, action: "hold",
            reason: verdict.reasons[0] || "Koruyucu çıkış veto edildi",
            price: exit.price, quantity: 0, checks: verdict.checks, dataAgeMs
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
          price: verdict.price, quantity: verdict.quantity, checks: verdict.checks, dataAgeMs
        });
      }

      if (policy.killSwitch) {
        state.lastReason = "Kill Switch açık · yeni giriş yok";
        await log({
          time, mode: state.mode, symbol: null, action: "hold",
          reason: "Kill Switch açık · yeni giriş yok",
          price: null, quantity: 0,
          checks: [{ name: "killSwitch", passed: false }],
          dataAgeMs
        });
        state.lastCycleAt = time;
        await persist();
        return statusSync();
      }

      const dailyLossLimit = policy.capital * policy.maxDailyLossPercent / 100;
      if (ledger.dailyRealizedLoss >= dailyLossLimit || ledgerDrawdownPercent(ledger) >= policy.maxDrawdownPercent) {
        const reason = ledger.dailyRealizedLoss >= dailyLossLimit ? "Günlük zarar limiti · yeni giriş yok" : "Azami düşüş limiti · yeni giriş yok";
        state.lastReason = reason;
        await log({
          time, mode: state.mode, symbol: null, action: "hold", reason,
          price: null, quantity: 0,
          checks: [
            { name: "dailyLoss", passed: ledger.dailyRealizedLoss < dailyLossLimit },
            { name: "maxDrawdown", passed: ledgerDrawdownPercent(ledger) < policy.maxDrawdownPercent }
          ],
          dataAgeMs
        });
        state.lastCycleAt = time;
        await persist();
        return statusSync();
      }

      const mode = resolveActiveMode(state.mode);
      const symbols = markedQuotes.map(quote => quote.symbol);
      const archive = await reader("atlas-chart-history.json", []);
      const bars = mergeBars(loadChartBars(archive, symbols, now), quotesToSampleBars(state.samples));
      if (now - lastRegime.at > 60_000) {
        try {
          const local = await reader("daily-history.json", {});
          const benchmarkBars = {};
          for (const symbol of ["SPY", "QQQ"]) {
            const saved = Array.isArray(local?.[symbol]) ? local[symbol] : local?.[symbol]?.bars;
            if (Array.isArray(saved) && saved.length) {
              benchmarkBars[symbol] = saved;
            } else {
              const pending = Promise.resolve(loadBars(symbol, "US"));
              const timeout = new Promise(resolve => setTimeout(() => resolve([]), 1500));
              benchmarkBars[symbol] = (await Promise.race([pending, timeout])) || [];
            }
          }
          lastRegime = { ...classifyMarketRegime({ benchmarkBars, fallbackBars: {} }), at: now };
        } catch {
          lastRegime = { regime: lastRegime.regime || "neutral", at: now };
        }
      }
      const decisions = mode.decide({ bars, quotes, positions: ledger.positions, policy, clock }) || [];
      if (!decisions.length) decisions.push({ action: "hold", symbol: null, reason: "Mod karar üretmedi" });

      for (const decision of decisions) {
        const verdict = evaluateRisk({ decision, ledger, policy, quotes, clock, regime: lastRegime.regime });
        if (decision.action === "hold" || !verdict.allowed) {
          await log({
            time, mode: state.mode, symbol: decision.symbol, action: !verdict.allowed && decision.action === "buy" ? "buy" : (decision.action === "hold" || !verdict.allowed ? "hold" : decision.action),
            reason: verdict.allowed ? (decision.reason || "Bekle") : (verdict.reasons[0] || decision.reason || "Risk motoru veto etti"),
            price: verdict.price, quantity: 0, checks: verdict.checks, dataAgeMs
          });
          if (!verdict.allowed && decision.action === "buy") state.lastReason = verdict.reasons[0] || "Risk motoru veto etti";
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
          checks: verdict.checks, dataAgeMs
        });
      }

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
      ledger: publicLedger(ledger, policy),
      qualification: evaluatePaperQualification({ ledger, policy, thresholds: qualificationThresholds })
    };
  }

  const timer = enabledTimer ? setInterval(() => { cycle().catch(() => {}); }, intervalMs) : null;
  timer?.unref();

  return {
    ready: () => ready,
    cycle,
    async status() { await ready; return statusSync(); },
    async getPolicy() { await ready; return publicRiskPolicy(policy); },
    async putPolicy(body = {}) {
      await ready;
      const next = normalizeRiskPolicy(body, { partial: true, current: policy });
      if (policy.killSwitch && next.killSwitch === false && body.killSwitch !== false) next.killSwitch = true;
      const capitalChanged = next.capital !== policy.capital;
      policy = next;
      if (capitalChanged && ledger.trades.length === 0 && ledger.positions.length === 0) {
        ledger = createPaperLedger(policy);
      }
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
        const quotes = await loadQuotes();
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
