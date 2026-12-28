// Paper-only crypto bot with its own ledger. Daily modes decide once per completed UTC
// day; the panic mode checks 5-minute bars on every cycle, the dip mode once per 5 minutes. In the Dry-Run stage each paper trade is
// also typed into the Atlas order form, which is never submitted.
import { isDeepStrictEqual } from "node:util";
import { loadDailyBars, loadExtendedHoursBars, mapPool, YAHOO_EXTENDED_MAX_AGE_MS } from "../market-history.mjs";
import { applyLedgerOrder, createPaperLedger, ledgerDrawdownPercent, ledgerEquity, markLedgerToMarket, publicLedger, rollLedgerDay } from "../paper-ledger.mjs";
import { readResearchFile, writeResearchFile } from "../research-schedule.mjs";
import { DEFAULT_RISK_POLICY } from "../risk-policy.mjs";
import { belowDayAverage, CRYPTO_MAX_POSITIONS, cryptoTargets, getCryptoMode, HOLD_BTC_TEXT, lastHour, listCryptoModes, panicSignal } from "./modes.mjs";

export const CRYPTO_STATE_FILE = "crypto-paper.json";
// Coins on the first page of Midas's own list (26 December 2026) that Yahoo quotes under the same ticker.
export const CRYPTO_UNIVERSE = Object.freeze(["BTC", "ETH", "XRP", "SOL", "BNB", "DOGE", "ADA", "TRX", "LINK", "AVAX", "XLM", "BCH", "LTC"]);
// The panic mode gains from more coins, the daily modes lose from them (docs/crypto-research.tr.md).
// The coins from ACT on were added on 28 December 2026: Yahoo's name is the Atlas name, two full years of prices, at least
// $20M median daily volume, not a dollar or gold coin (research/crypto_yahoo_check.mjs).
export const PANIC_UNIVERSE = Object.freeze([...CRYPTO_UNIVERSE, "NEAR", "HBAR", "AAVE", "CRO", "QNT",
  "ACT", "AERO", "ALGO", "ARB", "ARKM", "ATOM", "BLUR", "CRV", "DOT", "ENA", "ETHFI", "FET", "FIL", "HYPE", "ICP", "INJ", "IO", "JST", "LDO",
  "OKB", "ONDO", "OP", "PENDLE", "PEPE", "SHIB", "SKY", "STRK", "SUI", "TAO", "TIA", "UNI", "USUAL", "VIRTUAL", "W", "WIF", "WLD", "ZRO"]);
// For these the plain ticker (SUI-USD) is missing or is another coin.
const YAHOO_TICKERS = Object.freeze({ ACT: "ACT33566-USD", AERO: "AERO29270-USD", ARB: "ARB11841-USD", HYPE: "HYPE32196-USD", IO: "IO29835-USD",
  PEPE: "PEPE24478-USD", SKY: "SKY33038-USD", STRK: "STRK22691-USD", SUI: "SUI20947-USD", TAO: "TAO22974-USD", UNI: "UNI7083-USD", ZRO: "ZRO26997-USD" });
export const yahooTicker = symbol => YAHOO_TICKERS[symbol] || `${symbol}-USD`;
const DOWNLOADS_AT_ONCE = 8;
const FIVE_MINUTES = 300_000;
const PANIC_COOLDOWN_MS = 30 * 60_000;
export const FEE_PERCENT = 0.15;
export const SPREAD_PERCENT = 0.15;
export const MAX_DRAWDOWN_PERCENT = 30;
const MIN_BARS = 150;
const MIN_ORDER_USD = 1;
// Yahoo's price is a few minutes old and Atlas adds its own buy/sell gap.
const DRY_RUN_SLIPPAGE_PERCENT = 1.5;
const TEST_ORDER_USD = 10;

export const CRYPTO_STAGES = Object.freeze([
  { id: "paper", label: "Paper", open: true, note: "Sanal para. Emir gönderilmez." },
  { id: "browser_dry_run", label: "Dry-Run", open: true,
    note: "Sanal işlem ayrıca Atlas'taki TL formuna yazılır. Emir ver'e basılmaz." },
  { id: "browser_live", label: "Canlı", open: false, note: "Kilitli. Önce paper sonuçları ve Dry-Run doğrulanmalı." }
]);

const utcDate = at => new Date(at).toISOString().slice(0, 10);
const ledgerFor = (capital, saved) =>
  createPaperLedger({ ...DEFAULT_RISK_POLICY, capital, maxOrderValue: Math.min(DEFAULT_RISK_POLICY.maxOrderValue, capital) }, saved);

function checkedCapital(value) {
  const capital = Number(value);
  if (!Number.isFinite(capital) || capital < 10 || capital > 1_000_000) throw new Error("Sermaye 10 ile 1.000.000 USD arasında olmalı");
  return Math.round(capital * 100) / 100;
}

/** Yahoo's last daily bar is today's unfinished one, so only days before `now` count. */
export function completedCloses(bars, now) {
  const today = utcDate(now);
  return (bars || []).filter(bar => utcDate(bar.time) < today && bar.close > 0).map(bar => ({ date: utcDate(bar.time), close: bar.close }));
}

export function createCryptoPaperService({
  enabledTimer = false, intervalMs = 60_000, nowFn = Date.now, reader = readResearchFile, writer = writeResearchFile,
  loadDaily = symbol => loadDailyBars(yahooTicker(symbol)),
  loadQuote = async symbol => (await loadExtendedHoursBars(yahooTicker(symbol)))?.quote || null,
  loadFiveMinute = async symbol => (await loadExtendedHoursBars(yahooTicker(symbol)))?.bars || null,
  sendDryRun = async () => { throw new Error("Atlas emir kuyruğu yok"); }, loadDryRuns = async () => []
} = {}) {
  let state = null;
  let queue = Promise.resolve();
  let dryRuns = [];
  let dipScan = null; // The 5-minute slot the dip mode last looked at; not saved, a restart may look again.

  const load = async () => {
    if (state) return;
    const saved = await reader(CRYPTO_STATE_FILE, null) || {};
    let mode = "crypto_panic", capital = 1000;
    try { mode = getCryptoMode(saved.mode).id; } catch { /* first start or an old mode name */ }
    try { capital = checkedCapital(saved.capital); } catch { /* first start */ }
    state = { schema: "atlas.crypto-paper.v1", running: saved.running === true, mode, capital,
      stage: saved.stage === "browser_dry_run" ? saved.stage : "paper",
      ledger: ledgerFor(capital, saved.ledger), decidedFor: saved.decidedFor || null, lastCycleAt: saved.lastCycleAt || null,
      lastReason: saved.lastReason || "Bot durdu", decisions: Array.isArray(saved.decisions) ? saved.decisions.slice(0, 60) : [] };
  };

  // One operation at a time, saved only when something changed.
  function run(action) {
    const next = queue.then(async () => {
      await load();
      const before = structuredClone(state);
      dryRuns = [];
      try {
        await action();
      } catch (error) {
        state = before;
        throw error;
      }
      if (!isDeepStrictEqual(before, state)) await writer(CRYPTO_STATE_FILE, state);
      // The paper trade stands even when Atlas cannot take the Dry-Run.
      for (const order of dryRuns) await sendDryRun(order).catch(() => {});
      return { ...view(), dryRuns: await loadDryRuns().catch(() => []) };
    });
    queue = next.catch(() => {});
    return next;
  }

  function view() {
    return { schema: state.schema, running: state.running, mode: state.mode, capital: state.capital, modes: listCryptoModes(),
      comparison: HOLD_BTC_TEXT, stages: CRYPTO_STAGES, stage: state.stage, universe: getCryptoMode(state.mode).intraday ? PANIC_UNIVERSE : CRYPTO_UNIVERSE, feePercent: FEE_PERCENT,
      spreadPercent: SPREAD_PERCENT, maxDrawdownPercent: MAX_DRAWDOWN_PERCENT, decidedFor: state.decidedFor,
      lastCycleAt: state.lastCycleAt, lastReason: state.lastReason, decisions: state.decisions,
      ledger: publicLedger(state.ledger), dataSource: "Yahoo Finance" };
  }

  async function quotesFor(symbols, now) {
    const rows = await Promise.all(symbols.map(async symbol => {
      const quote = await Promise.resolve(loadQuote(symbol)).catch(() => null);
      const age = now - Date.parse(quote?.capturedAt);
      return quote?.price > 0 && age <= YAHOO_EXTENDED_MAX_AGE_MS ? { symbol, price: quote.price } : null;
    }));
    return rows.filter(Boolean);
  }

  function fill(side, symbol, quantity, quotePrice, reason, time) {
    const price = quotePrice * (1 + (side === "buy" ? 1 : -1) * SPREAD_PERCENT / 100);
    state.ledger = applyLedgerOrder({ ledger: state.ledger, side, symbol, quantity, price, reason, time, mode: state.mode,
      fee: quantity * price * FEE_PERCENT / 100 });
    // The shared ledger rounds a trade's price to cents, which would erase a coin worth a few cents.
    state.ledger.trades[0].price = price;
    if (state.stage === "browser_dry_run") dryRuns.push(dryRunOrder(side, symbol, quantity * price, quotePrice));
  }

  const dryRunOrder = (side, symbol, notionalUsd, expectedPrice) =>
    ({ side, symbol, notionalUsd, expectedPrice, maxSlippagePercent: DRY_RUN_SLIPPAGE_PERCENT });

  function buy(symbol, slot, quotePrice, reason, time) {
    // Leaves room for the fee, so cash never goes below zero.
    const value = Math.min(slot, state.ledger.cash) / (1 + FEE_PERCENT / 100) - .01;
    const quantity = Math.floor(value / (quotePrice * (1 + SPREAD_PERCENT / 100)) * 1e6) / 1e6;
    if (value < Math.max(MIN_ORDER_USD, slot * .2) || !(quantity > 0)) return false;
    fill("buy", symbol, quantity, quotePrice, reason, time);
    return true;
  }

  async function buyBlock() {
    if ((await reader("risk-policy.json", null))?.killSwitch === true) return "Kill Switch açık · yeni alım yok";
    const drawdown = ledgerDrawdownPercent(state.ledger);
    return drawdown >= MAX_DRAWDOWN_PERCENT ? `Zirveden düşüş %${drawdown.toFixed(1)} · yeni alım yok` : null;
  }

  // Both scans return the coins to buy, deepest fall first, or null when nothing can qualify now.
  async function panicScan(params, free, now) {
    const hour = async symbol => lastHour(await Promise.resolve(loadFiveMinute(symbol)).catch(() => null), now);
    const market = await hour("BTC");
    // Without a falling Bitcoin no coin can qualify, so the other downloads are skipped.
    if (!market) state.lastReason = "5 dakikalık BTC verisi bekleniyor";
    else if (market.change > -params.marketDrop) state.lastReason = `Panik yok · BTC son 1 saatte %${market.change.toFixed(1)}`;
    if (!market || market.change > -params.marketDrop) return null;
    const crashed = (await mapPool(PANIC_UNIVERSE.filter(free), DOWNLOADS_AT_ONCE, async symbol => ({ symbol, hour: await hour(symbol) })))
      .filter(item => panicSignal(item.hour, market, params)).sort((a, b) => a.hour.change - b.hour.change);
    return { note: `Piyasa düşüyor · BTC son 1 saatte %${market.change.toFixed(1)}`,
      coins: crashed.map(({ symbol, hour: { change } }) => ({ symbol, reason: `Panik: 1 saatte %${change.toFixed(1)}, BTC %${market.change.toFixed(1)}` })) };
  }

  async function dipScanCoins(params, free, now) {
    // Every coin is downloaded, so once per new 5-minute bar is enough.
    const slot = Math.floor(now / FIVE_MINUTES);
    if (slot === dipScan) return null;
    dipScan = slot;
    const rows = (await mapPool(PANIC_UNIVERSE, DOWNLOADS_AT_ONCE, async symbol =>
      ({ symbol, day: belowDayAverage(await Promise.resolve(loadFiveMinute(symbol)).catch(() => null), now) }))).filter(item => item.day);
    if (!rows.length) {
      state.lastReason = "5 dakikalık coin verisi bekleniyor";
      return null;
    }
    const dips = rows.filter(({ symbol, day }) => day.change <= -params.belowAverage && day.rising && free(symbol)).sort((a, b) => a.day.change - b.day.change);
    return { note: `Dip aranıyor · ${rows.length} coin tarandı`,
      coins: dips.map(({ symbol, day }) => ({ symbol, reason: `Dip: 24 saat ortalamasından %${day.change.toFixed(1)}` })) };
  }

  async function intradayCycle({ id, params }, prices, now, time) {
    const actions = [];
    for (const { symbol, quantity, averageEntry, openedAt } of [...state.ledger.positions]) {
      const price = prices.get(symbol);
      const reason = price <= averageEntry * (1 - params.stopPercent / 100) ? `%${params.stopPercent} stop`
        : now - Date.parse(openedAt) >= params.holdMs ? "24 saat doldu" : null;
      if (!(price > 0) || !reason) continue;
      fill("sell", symbol, quantity, price, reason, time);
      actions.push({ side: "sell", symbol, reason });
    }
    const free = symbol => !state.ledger.positions.some(item => item.symbol === symbol)
      && !state.ledger.trades.some(trade => trade.symbol === symbol && trade.side === "sell" && now - Date.parse(trade.at) < PANIC_COOLDOWN_MS);
    const found = await (id === "crypto_dip" ? dipScanCoins : panicScan)(params, free, now);
    if (found) {
      const blocked = await buyBlock();
      const quotes = blocked ? [] : await quotesFor(found.coins.map(item => item.symbol), now);
      const slot = ledgerEquity(state.ledger) / params.slots;
      for (const { symbol, reason } of found.coins) {
        const price = quotes.find(quote => quote.symbol === symbol)?.price;
        if (price && state.ledger.positions.length < params.slots && buy(symbol, slot, price, reason, time)) actions.push({ side: "buy", symbol, reason });
      }
      state.lastReason = blocked || `${found.note} · ${found.coins.length} uygun coin`;
    }
    if (actions.length) {
      state.lastReason = `${actions.length} paper işlem yapıldı`;
      state.decisions = [{ at: time, mode: state.mode, actions, note: state.lastReason }, ...state.decisions].slice(0, 60);
    }
  }

  async function cycle() {
    const now = nowFn(), time = new Date(now).toISOString(), yesterday = utcDate(now - 86_400_000);
    state.ledger = rollLedgerDay(state.ledger, { date: utcDate(now) });
    state.lastCycleAt = time;
    const held = state.ledger.positions.map(position => position.symbol);
    const marks = await quotesFor(held, now);
    if (marks.length) state.ledger = markLedgerToMarket(state.ledger, marks);
    const mode = getCryptoMode(state.mode);
    if (mode.intraday) return intradayCycle(mode, new Map(marks.map(quote => [quote.symbol, quote.price])), now, time);
    if (state.decidedFor === yesterday) return;

    const history = {};
    await Promise.all(CRYPTO_UNIVERSE.map(async symbol => {
      const closes = completedCloses(await Promise.resolve(loadDaily(symbol)).catch(() => null), now);
      if (closes.length >= MIN_BARS && closes.at(-1).date === yesterday) history[symbol] = closes.map(bar => bar.close);
    }));
    const missing = ["BTC", ...held].filter(symbol => !history[symbol]);
    if (missing.length) {
      state.lastReason = `Günlük kapanış verisi bekleniyor · ${[...new Set(missing)].join(", ")}`;
      return;
    }

    // Same coins in the same order as the replay, whatever order the downloads finished in.
    const ordered = Object.fromEntries(CRYPTO_UNIVERSE.filter(symbol => history[symbol]).map(symbol => [symbol, history[symbol]]));
    const targets = cryptoTargets(getCryptoMode(state.mode), ordered, held);
    const wanted = targets.map(target => target.symbol);
    const sells = held.filter(symbol => !wanted.includes(symbol));
    const blocked = await buyBlock();
    const buys = blocked ? [] : targets.filter(target => !held.includes(target.symbol));
    const quotes = new Map((await quotesFor([...new Set([...held, ...buys.map(target => target.symbol)])], now)).map(q => [q.symbol, q.price]));
    const unpriced = [...sells, ...buys.map(target => target.symbol)].filter(symbol => !quotes.has(symbol));
    if (unpriced.length) {
      state.lastReason = `Güncel fiyat bekleniyor · ${unpriced.join(", ")}`;
      return;
    }

    const actions = [];
    for (const symbol of sells) {
      const position = state.ledger.positions.find(item => item.symbol === symbol);
      const reason = "Mod koşulu artık sağlanmıyor";
      fill("sell", symbol, position.quantity, quotes.get(symbol), reason, time);
      actions.push({ side: "sell", symbol, reason });
    }
    const slot = ledgerEquity(state.ledger) / CRYPTO_MAX_POSITIONS;
    for (const { symbol, reason } of buys) {
      if (buy(symbol, slot, quotes.get(symbol), reason, time)) actions.push({ side: "buy", symbol, reason });
    }
    state.decidedFor = yesterday;
    state.lastReason = blocked || (actions.length ? `${actions.length} paper işlem yapıldı`
      : wanted.length ? "Pozisyonlar korunuyor" : "Koşulu sağlayan coin yok · nakitte bekleniyor");
    state.decisions = [{ at: time, closeDate: yesterday, mode: state.mode, targets, actions, note: state.lastReason }, ...state.decisions].slice(0, 60);
  }

  const timer = enabledTimer ? setInterval(() => {
    run(async () => { if (state.running) await cycle(); }).catch(() => {});
  }, intervalMs) : null;
  timer?.unref?.();

  return {
    status: () => run(async () => {}),
    start: () => run(async () => { state.running = true; await cycle(); }),
    stopSession: () => run(async () => { state.running = false; state.lastReason = "Bot durdu"; }),
    cycle: () => run(async () => { if (!state.running) throw new Error("Önce kripto botu başlat"); await cycle(); }),
    configure: body => run(async () => {
      if (body?.stage != null) {
        if (!CRYPTO_STAGES.some(stage => stage.open && stage.id === body.stage)) throw new Error("Kripto için yalnızca Paper ve Dry-Run açık");
        state.stage = body.stage;
      }
      if (body?.mode != null && body.mode !== state.mode) {
        state.mode = getCryptoMode(body.mode).id;
        state.decidedFor = null;
      }
      if (body?.capital != null) {
        const capital = checkedCapital(body.capital);
        if (capital !== state.capital) {
          if (state.ledger.trades.length || state.ledger.positions.length) throw new Error("Sermayeyi değiştirmek için önce kripto defterini sıfırla");
          state.capital = capital;
          state.ledger = ledgerFor(capital);
        }
      }
    }),
    testDryRun: body => run(async () => {
      const symbol = String(body?.symbol || "BTC").toUpperCase();
      if (!PANIC_UNIVERSE.includes(symbol)) throw new Error("Bu coin listede yok");
      const [quote] = await quotesFor([symbol], nowFn());
      if (!quote) throw new Error(`${symbol} için güncel fiyat yok`);
      await sendDryRun(dryRunOrder(body?.side === "sell" ? "sell" : "buy", symbol, TEST_ORDER_USD, quote.price));
    }),
    reset: () => run(async () => {
      state.running = false;
      state.ledger = ledgerFor(state.capital);
      state.decidedFor = null;
      state.decisions = [];
      state.lastReason = "Kripto defteri sıfırlandı";
    }),
    stop: () => { if (timer) clearInterval(timer); }
  };
}
