import { normalizeRiskSettings } from "./paper-engine.mjs";
import { marketClock, marketSession, readResearchFile, writeResearchFile } from "./research-schedule.mjs";

const SOURCE_NAMES = new Set(["midas-atlas-visible-quote-table", "midas-atlas-visible-watchlist"]);
const MAX_QUOTE_AGE_MS = 30_000;
const round = value => Math.round(value * 1e6) / 1e6;
const cents = value => Math.round(value * 100) / 100;

export function createMultiAssetPaperState(settings = {}) {
  const risk = normalizeRiskSettings(settings);
  return {
    date: null,
    cash: risk.capital,
    dailyLoss: 0,
    openPosition: null,
    symbols: {},
    trades: [],
    lastSnapshotAt: null,
    status: "Atlas fiyatı bekleniyor"
  };
}

function validQuotes(snapshot) {
  return (Array.isArray(snapshot?.quotes) ? snapshot.quotes : []).filter(quote =>
    typeof quote?.symbol === "string" && /^[A-Z][A-Z0-9.-]{0,11}$/.test(quote.symbol) &&
    quote.market === "US" && quote.currency === "USD" && Number.isFinite(quote.price) && quote.price > 0
  );
}

function addTrade(state, trade) {
  state.trades.unshift({ ...trade, time: new Date(trade.time).toISOString() });
  state.trades = state.trades.slice(0, 100);
}

function closePosition(state, quote, reason, settings, feeBps, slippageBps, time) {
  const position = state.openPosition;
  const feeRate = feeBps / 10_000;
  const slipRate = slippageBps / 10_000;
  const rawPrice = reason === "target" ? Math.min(quote.price, position.target) : quote.price;
  const price = rawPrice * (1 - slipRate);
  const proceeds = position.quantity * price * (1 - feeRate);
  const pnl = proceeds - position.cost;
  state.cash = cents(state.cash + proceeds);
  state.dailyLoss = cents(state.dailyLoss + Math.max(0, -pnl));
  addTrade(state, { side: "sell", symbol: position.symbol, quantity: position.quantity, price: cents(price), pnl: cents(pnl), reason, time });
  state.openPosition = null;
  return pnl;
}

function recentMomentum(samples, at) {
  const time = Date.parse(at);
  const reference = [...samples].reverse().find(sample => {
    const age = time - Date.parse(sample.at);
    return age >= 120_000 && age <= 300_000;
  });
  if (!reference) return null;
  return { percent: (samples.at(-1).price / reference.price - 1) * 100, referenceAt: reference.at };
}

export function stepMultiAssetOrbPaper(previousState, snapshot, options = {}) {
  const risk = normalizeRiskSettings(options.settings || {});
  const state = structuredClone(previousState || createMultiAssetPaperState(risk));
  const feeBps = Number(options.feeBps ?? 2);
  const slippageBps = Number(options.slippageBps ?? 5);
  if (![feeBps, slippageBps].every(value => Number.isFinite(value) && value >= 0 && value <= 100)) throw new Error("Geçersiz işlem maliyeti");
  const now = Number(options.now ?? Date.now());
  const captured = Date.parse(snapshot?.capturedAt || "");
  const age = now - captured;
  if (!SOURCE_NAMES.has(snapshot?.source) || !Number.isFinite(captured) || age < 0 || age > MAX_QUOTE_AGE_MS) {
    state.status = state.openPosition ? "Atlas kotasyonu eski · açık sanal pozisyon yakından izlenmeli" : "Güncel Atlas kotasyonu bekleniyor";
    return { state, processed: false, tradesAdded: [] };
  }
  if (snapshot.capturedAt === state.lastSnapshotAt) return { state, processed: false, tradesAdded: [] };
  const quotes = validQuotes(snapshot);
  if (!quotes.length) {
    state.status = "Görünür USD sembolü yok";
    return { state, processed: false, tradesAdded: [] };
  }
  state.lastSnapshotAt = snapshot.capturedAt;
  const clock = marketClock(new Date(captured));
  const session = marketSession(clock.date);
  const sessionEnd = session.early ? 780 : 960;
  const newDay = state.date !== clock.date;
  if (newDay) {
    state.date = clock.date;
    state.dailyLoss = 0;
    state.symbols = {};
  }
  const previousTradeCount = state.trades.length;
  if (!session.open || clock.minute < 570) {
    state.status = "ABD normal seansı 09:30 NY açılış aralığı bekleniyor";
    return { state, processed: true, tradesAdded: [] };
  }
  if (clock.minute >= sessionEnd) {
    const quote = state.openPosition && validQuotes(snapshot).find(item => item.symbol === state.openPosition.symbol);
    if (quote) closePosition(state, quote, "seans sonu", risk, feeBps, slippageBps, snapshot.capturedAt);
    state.status = state.openPosition ? "Seans kapandı · açık sanal pozisyon için güncel Atlas kotasyonu bekleniyor" : "Seans kapandı";
    return { state, processed: true, tradesAdded: state.trades.slice(0, 1) };
  }

  const latestBySymbol = new Map(quotes.map(quote => [quote.symbol, quote]));
  const beforeRangeEnd = clock.minute < 585;
  const candidates = [];
  for (const quote of quotes) {
    const item = state.symbols[quote.symbol] ||= {
      openingHigh: null, openingLow: null, openingSamples: 0, rangeReady: false,
      breakoutAt: null, retested: false, traded: false, samples: []
    };
    if (!item.samples.length || item.samples.at(-1).at !== snapshot.capturedAt) {
      item.samples.push({ at: snapshot.capturedAt, price: quote.price });
      item.samples = item.samples.slice(-80);
    }
    if (beforeRangeEnd) {
      item.openingHigh = item.openingHigh === null ? quote.price : Math.max(item.openingHigh, quote.price);
      item.openingLow = item.openingLow === null ? quote.price : Math.min(item.openingLow, quote.price);
      item.openingSamples += 1;
      continue;
    }
    if (!item.rangeReady && item.openingSamples >= 3 && item.openingHigh > item.openingLow) item.rangeReady = true;
    if (!item.rangeReady || item.traded) continue;
    const high = item.openingHigh;
    const momentum = recentMomentum(item.samples, snapshot.capturedAt);
    if (quote.price < high * 0.9975) {
      item.breakoutAt = null;
      item.retested = false;
    } else if (item.breakoutAt && !item.retested && Date.parse(snapshot.capturedAt) > Date.parse(item.breakoutAt) && quote.price >= high * 0.998 && quote.price <= high * 1.0025) {
      item.retested = true;
    } else if (!item.breakoutAt && quote.price >= high * 1.001) {
      item.breakoutAt = snapshot.capturedAt;
    }
    if (item.retested && quote.price >= high * 1.001 && momentum?.percent >= 0.15) {
      candidates.push({ symbol: quote.symbol, quote, momentum: momentum.percent, breakout: quote.price / high - 1 });
    }
  }

  let exited = false;
  if (state.openPosition) {
    const quote = latestBySymbol.get(state.openPosition.symbol);
    if (state.openPosition.sessionDate !== clock.date && quote) {
      closePosition(state, quote, "sonraki seans güvenlik çıkışı", risk, feeBps, slippageBps, snapshot.capturedAt);
      exited = true;
    } else if (quote) {
      state.openPosition.lastPrice = quote.price;
      if (quote.price <= state.openPosition.stop) {
        closePosition(state, quote, "stop", risk, feeBps, slippageBps, snapshot.capturedAt);
        exited = true;
      } else if (quote.price >= state.openPosition.target) {
        closePosition(state, quote, "target", risk, feeBps, slippageBps, snapshot.capturedAt);
        exited = true;
      } else if (clock.minute >= sessionEnd - 5) {
        closePosition(state, quote, "seans sonu", risk, feeBps, slippageBps, snapshot.capturedAt);
        exited = true;
      }
    }
  }

  const dailyLossLimit = risk.capital * risk.maxDailyLossPercent / 100;
  const buysToday = state.trades.filter(trade => trade.side === "buy" && trade.time.startsWith(clock.date)).length;
  if (!state.openPosition && !exited && !beforeRangeEnd && state.dailyLoss < dailyLossLimit && buysToday < 5 && candidates.length) {
    candidates.sort((a, b) => b.momentum - a.momentum || b.breakout - a.breakout || a.symbol.localeCompare(b.symbol));
    const selected = candidates[0];
    const feeRate = feeBps / 10_000;
    const slipRate = slippageBps / 10_000;
    const remainingLoss = Math.max(0, dailyLossLimit - state.dailyLoss);
    const riskPerDollar = risk.stopLossPercent / 100 + 2 * (feeRate + slipRate);
    const notional = Math.min(state.cash / (1 + feeRate), risk.maxOrderValue, remainingLoss / riskPerDollar);
    const entryPrice = selected.quote.price * (1 + slipRate);
    const quantity = Math.floor(notional / entryPrice * 1_000_000) / 1_000_000;
    const cost = quantity * entryPrice * (1 + feeRate);
    if (quantity > 0 && cost <= state.cash + 1e-8) {
      state.cash = cents(state.cash - cost);
      const stop = entryPrice * (1 - risk.stopLossPercent / 100);
      const target = entryPrice * (1 + 2 * risk.stopLossPercent / 100);
      state.openPosition = { symbol: selected.symbol, quantity, entryPrice, cost, stop, target, lastPrice: selected.quote.price, openedAt: snapshot.capturedAt, sessionDate: clock.date, momentumPct: selected.momentum };
      state.symbols[selected.symbol].traded = true;
      addTrade(state, { side: "buy", symbol: selected.symbol, quantity, price: cents(entryPrice), pnl: 0, reason: "15 dk açılış aralığı · kırılım + retest + fiyat momentumu", time: snapshot.capturedAt });
      state.status = `${selected.symbol} sanal alış · Atlas ORB fiyat sinyali`;
    }
  } else if (state.openPosition) {
    state.status = `${state.openPosition.symbol} sanal pozisyon açık · stop ${cents(state.openPosition.stop)} · hedef ${cents(state.openPosition.target)}`;
  } else if (state.dailyLoss >= dailyLossLimit) {
    state.status = "Günlük sanal zarar sınırına ulaşıldı · yeni giriş yok";
  } else if (!beforeRangeEnd) {
    state.status = candidates.length ? "Aday sinyali var · sanal hesap beklemede" : "Kırılım + retest sinyali bekleniyor";
  } else {
    state.status = "İlk 15 dk açılış aralığı toplanıyor";
  }
  return { state, processed: true, tradesAdded: state.trades.slice(0, Math.max(0, state.trades.length - previousTradeCount)).reverse() };
}

export function createMultiAssetPaperService({ enabledTimer = false, loadVisibleQuotes = async () => null, reader = readResearchFile, writer = writeResearchFile, nowFn = () => Date.now() } = {}) {
  let config = { enabled: false, startAt: null, risk: normalizeRiskSettings(), feeBps: 2, slippageBps: 5 };
  let state = createMultiAssetPaperState(config.risk);
  let report = null;
  let running = false;
  let lastSnapshotAt = null;
  const ready = reader("atlas-multi-paper.json", null).then(saved => {
    if (saved?.config && typeof saved.config.enabled === "boolean") {
      config = saved.config;
      state = saved.state || createMultiAssetPaperState(config.risk);
      report = saved.report || null;
      lastSnapshotAt = saved.lastSnapshotAt || state.lastSnapshotAt;
    }
  });
  const save = () => writer("atlas-multi-paper.json", { config, state, report, lastSnapshotAt });

  async function tick() {
    await ready;
    if (!config.enabled || running) return;
    running = true;
    try {
      const live = await loadVisibleQuotes();
      const usable = validQuotes(live?.snapshot);
      const now = nowFn();
      if (!live?.connected || live.stale || !usable.length) {
        const status = state.openPosition ? "Atlas kotasyonu eski · açık sanal pozisyonu yakından izle" : "Güncel Atlas görünür USD kotasyonu bekleniyor";
        report = { ...(report || {}), status, checkedAt: new Date(now).toISOString(), connected: false, universe: usable.map(item => item.symbol) };
        await save();
        return;
      }
      if (live.snapshot.capturedAt === lastSnapshotAt) return;
      const stepped = stepMultiAssetOrbPaper(state, live.snapshot, { settings: config.risk, feeBps: config.feeBps, slippageBps: config.slippageBps, now });
      state = stepped.state;
      lastSnapshotAt = live.snapshot.capturedAt;
      const clock = marketClock(new Date(now));
      const session = marketSession(clock.date);
      const sessionEnd = session.early ? 780 : 960;
      const openPosition = state.openPosition;
      if (openPosition && openPosition.sessionDate === clock.date && clock.minute >= sessionEnd && !state.openPosition) config.enabled = false;
      else if (!openPosition && session.open && clock.minute >= sessionEnd) config.enabled = false;
      report = {
        status: state.status,
        checkedAt: new Date(now).toISOString(),
        connected: true,
        source: live.snapshot.source,
        quoteCapturedAt: live.snapshot.capturedAt,
        universe: usable.map(item => item.symbol),
        capital: config.risk.capital,
        cash: state.cash,
        dailyLoss: state.dailyLoss,
        equity: cents(state.cash + (state.openPosition ? state.openPosition.quantity * state.openPosition.lastPrice : 0)),
        position: state.openPosition,
        trades: state.trades.slice(0, 100),
        bars: "15 dk açılış aralığı yerel Atlas fiyat örneklerinden türetilir · hacim yok"
      };
      await save();
    } catch (error) {
      report = { ...(report || {}), status: String(error?.message || "Paper hesaplama hatası").slice(0, 150), checkedAt: new Date(nowFn()).toISOString() };
      await save();
    } finally {
      running = false;
    }
  }
  const timer = enabledTimer ? setInterval(() => { tick().catch(() => {}); }, 10_000) : null;
  timer?.unref();
  return {
    async status() { await ready; return { config, report, state, running }; },
    async configure(body = {}) {
      await ready;
      if (config.enabled || running) throw new Error("Paper izleme açıkken risk ayarları değiştirilemez");
      if (state.openPosition || (state.trades || []).length) throw new Error("İşlem geçmişi olan paper hesabının risk ayarı bu ekrandan değiştirilemez");
      const risk = normalizeRiskSettings(body.risk || {});
      config = { ...config, risk };
      state = createMultiAssetPaperState(risk);
      report = null;
      lastSnapshotAt = null;
      await save();
      return { config, report, state, running };
    },
    async start(body) {
      await ready;
      if (config.enabled || running) throw new Error("Çoklu sembol paper zaten etkin");
      const risk = normalizeRiskSettings(body.risk || {});
      const feeBps = Number(body.feeBps ?? 2);
      const slippageBps = Number(body.slippageBps ?? 5);
      if (![feeBps, slippageBps].every(value => Number.isFinite(value) && value >= 0 && value <= 100)) throw new Error("Geçersiz işlem maliyeti");
      const live = await loadVisibleQuotes();
      const quotes = validQuotes(live?.snapshot);
      if (!live?.connected || live.stale || quotes.length < 2) throw new Error("En az iki güncel USD sembolü için Atlas görünür piyasa listesine bağlan");
      config = { enabled: true, startAt: new Date(nowFn()).toISOString(), risk, feeBps, slippageBps, source: "atlas-visible-quote-table" };
      state = createMultiAssetPaperState(risk);
      report = { status: "Çoklu sembol ORB paper etkin · açılış aralığı bekleniyor", checkedAt: new Date(nowFn()).toISOString(), connected: true, source: live.snapshot.source, quoteCapturedAt: live.snapshot.capturedAt, universe: quotes.map(item => item.symbol), capital: risk.capital, cash: risk.capital, dailyLoss: 0, equity: risk.capital, position: null, trades: [], bars: "15 dk açılış aralığı yerel Atlas fiyat örneklerinden türetilir · hacim yok" };
      lastSnapshotAt = null;
      await save();
      await tick();
      return { config, report };
    },
    async stopSession() {
      await ready;
      if (running) throw new Error("Paper hesabı güncelleniyor");
      config = { ...config, enabled: false };
      report = { ...(report || {}), status: state.openPosition ? "Paper izleme durdu · açık sanal pozisyon ayrı olarak gösteriliyor" : "Çoklu sembol paper durdu", checkedAt: new Date().toISOString() };
      await save();
      return config;
    },
    stop() { if (timer) clearInterval(timer); }
  };
}
