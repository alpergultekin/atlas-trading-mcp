const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const cents = value => Math.round(value * 100) / 100;
const pctRound = value => Math.round(value * 100) / 100;
const qtyRound = value => Math.round(value * 1e6) / 1e6;

export const SLEEVE_STARTED_IN_WINDOW_NOTE = "Bot kovaları bu dönem içinde başladı · kova başlangıcından beri";
export const SLEEVE_LEDGER_METHOD_LABEL = "Paper defter işlemleri ve açık pozisyonlar";
export const SLEEVE_START_METHOD_LABEL = "Kova başlangıcından beri";

function finitePositive(value) {
  return Number.isFinite(value) && value > 0;
}

function timeMs(value) {
  const ms = typeof value === "number" ? value : Date.parse(value || "");
  return Number.isFinite(ms) ? ms : null;
}

function barTimeMs(bar) {
  if (Number.isFinite(bar?.time) && bar.time > 1e12) return bar.time;
  if (Number.isFinite(bar?.time) && bar.time > 1e9) return bar.time * 1000;
  return timeMs(bar?.time || bar?.date);
}

function barClose(bar) {
  if (finitePositive(bar?.adjusted)) return bar.adjusted;
  if (finitePositive(bar?.close)) return bar.close;
  return null;
}

function historyBars(store, symbol) {
  const saved = store?.[symbol];
  if (Array.isArray(saved)) return saved;
  if (Array.isArray(saved?.bars)) return saved.bars;
  return [];
}

function sleeveTrades(sleeve) {
  if (Array.isArray(sleeve?.trades)) return sleeve.trades;
  if (Array.isArray(sleeve?.ledger?.trades)) return sleeve.ledger.trades;
  return [];
}

function sleevePositions(sleeve) {
  if (Array.isArray(sleeve?.positions)) return sleeve.positions;
  if (Array.isArray(sleeve?.ledger?.positions)) return sleeve.ledger.positions;
  return [];
}

function sleeveCash(sleeve) {
  if (Number.isFinite(sleeve?.cash)) return sleeve.cash;
  if (Number.isFinite(sleeve?.ledger?.cash)) return sleeve.ledger.cash;
  return null;
}

export function sleeveActivityStartMs(sleeve) {
  const times = [];
  const started = timeMs(sleeve?.startedAt);
  if (started != null) times.push(started);
  for (const trade of sleeveTrades(sleeve)) {
    const at = timeMs(trade?.at);
    if (at != null) times.push(at);
  }
  for (const position of sleevePositions(sleeve)) {
    const at = timeMs(position?.openedAt);
    if (at != null) times.push(at);
  }
  return times.length ? Math.min(...times) : null;
}

export function periodWindowStartMs(spec, now) {
  if (!spec || spec.id === "since_cost") return null;
  if (spec.id === "1d") {
    const date = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    }).format(new Date(now));
    const utcGuess = Date.parse(`${date}T05:00:00.000Z`);
    for (const offsetHours of [4, 5, 6]) {
      const candidate = Date.parse(`${date}T0${offsetHours}:00:00.000Z`);
      const shown = new Intl.DateTimeFormat("en-CA", {
        timeZone: "America/New_York",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
      }).format(new Date(candidate));
      if (shown.startsWith(date) && shown.endsWith("00:00")) return candidate;
    }
    return Number.isFinite(utcGuess) ? utcGuess : now - DAY_MS;
  }
  if (spec.durationMs > 0) return now - spec.durationMs;
  return now - DAY_MS;
}

function priceAt(symbol, atMs, { hourlyHistory, dailyHistory }) {
  const hourly = historyBars(hourlyHistory, symbol)
    .map(bar => ({ time: barTimeMs(bar), close: barClose(bar) }))
    .filter(bar => bar.time != null && finitePositive(bar.close))
    .sort((a, b) => a.time - b.time);
  const hourlyBase = hourly.findLast(bar => bar.time <= atMs + HOUR_MS);
  if (hourlyBase && hourlyBase.time >= atMs - 6 * HOUR_MS) return hourlyBase.close;
  const daily = historyBars(dailyHistory, symbol)
    .map(bar => ({ time: barTimeMs(bar), close: barClose(bar) }))
    .filter(bar => bar.time != null && finitePositive(bar.close))
    .sort((a, b) => a.time - b.time);
  const dailyBase = daily.findLast(bar => bar.time <= atMs + 12 * HOUR_MS);
  if (dailyBase) return dailyBase.close;
  if (hourlyBase) return hourlyBase.close;
  return null;
}

function reverseTrade(state, trade) {
  const quantity = Number(trade?.quantity);
  const price = Number(trade?.price);
  if (!(quantity > 0) || !(price > 0) || typeof trade?.symbol !== "string") return false;
  const value = Number.isFinite(trade.value) ? trade.value : cents(quantity * price);
  if (trade.side === "buy") {
    state.cash = cents(state.cash + value);
    const existing = state.positions.get(trade.symbol);
    if (!existing) return false;
    existing.quantity = qtyRound(existing.quantity - quantity);
    if (existing.quantity <= 1e-8) state.positions.delete(trade.symbol);
    return true;
  }
  if (trade.side === "sell" || trade.side === "stop") {
    state.cash = cents(state.cash - value);
    const realized = Number(trade.realizedPnl) || 0;
    const entry = price - realized / quantity;
    const existing = state.positions.get(trade.symbol);
    if (existing) {
      const total = existing.quantity + quantity;
      existing.averageEntry = ((existing.quantity * existing.averageEntry) + quantity * entry) / total;
      existing.quantity = qtyRound(total);
    } else {
      state.positions.set(trade.symbol, {
        symbol: trade.symbol,
        quantity: qtyRound(quantity),
        averageEntry: entry,
        lastPrice: entry
      });
    }
    return true;
  }
  return false;
}

export function reconstructSleeveEquityAt(sleeve, atMs, priceSources = {}) {
  const cashNow = sleeveCash(sleeve);
  if (!Number.isFinite(cashNow) || !Number.isFinite(atMs)) return null;
  const state = {
    cash: cashNow,
    positions: new Map()
  };
  for (const position of sleevePositions(sleeve)) {
    if (!position?.symbol || !(Number(position.quantity) > 0)) continue;
    state.positions.set(position.symbol, {
      symbol: position.symbol,
      quantity: qtyRound(position.quantity),
      averageEntry: Number(position.averageEntry) || Number(position.lastPrice) || 0,
      lastPrice: Number.isFinite(position.lastPrice) ? position.lastPrice : position.averageEntry
    });
  }
  const trades = sleeveTrades(sleeve);
  for (const trade of trades) {
    const at = timeMs(trade?.at);
    if (at == null) {
      if (trades.length) return null;
      continue;
    }
    if (at <= atMs) continue;
    if (!reverseTrade(state, trade)) return null;
  }
  let marked = 0;
  for (const position of state.positions.values()) {
    const historical = priceAt(position.symbol, atMs, priceSources);
    if (!finitePositive(historical)) return null;
    marked += position.quantity * historical;
  }
  const equity = cents(state.cash + marked);
  return Number.isFinite(equity) ? equity : null;
}

function sinceStartReturn(sleeve, spec, now, { startedInWindow = false } = {}) {
  const capital = Number(sleeve?.capital);
  const equity = Number(sleeve?.equity);
  if (!finitePositive(capital) || !Number.isFinite(equity)) return null;
  const pnl = equity - capital;
  const note = startedInWindow && (spec.id === "1w" || spec.id === "1m")
    ? SLEEVE_STARTED_IN_WINDOW_NOTE
    : SLEEVE_START_METHOD_LABEL;
  return {
    available: true,
    startAt: sleeve?.startedAt || null,
    endAt: new Date(now).toISOString(),
    startValue: cents(capital),
    endValue: cents(equity),
    pnl: cents(pnl),
    returnPct: pctRound((pnl / capital) * 100),
    method: "sleeve_start",
    methodLabel: note,
    windowNote: startedInWindow ? note : null
  };
}

function ledgerWindowReturn(sleeve, spec, now, priceSources) {
  const startMs = periodWindowStartMs(spec, now);
  const equity = Number(sleeve?.equity);
  if (!Number.isFinite(equity) || startMs == null) return null;
  const startEquity = reconstructSleeveEquityAt(sleeve, startMs, priceSources);
  if (!finitePositive(startEquity) || !Number.isFinite(startEquity)) return null;
  const pnl = equity - startEquity;
  return {
    available: true,
    startAt: new Date(startMs).toISOString(),
    endAt: new Date(now).toISOString(),
    startValue: cents(startEquity),
    endValue: cents(equity),
    pnl: cents(pnl),
    returnPct: pctRound((pnl / startEquity) * 100),
    method: "ledger",
    methodLabel: SLEEVE_LEDGER_METHOD_LABEL,
    windowNote: null
  };
}

function hasWindowActivity(sleeve, startMs) {
  const trades = sleeveTrades(sleeve);
  const positions = sleevePositions(sleeve);
  if (!trades.length && !positions.length) return false;
  if (startMs == null) return trades.length > 0 || positions.length > 0;
  const timed = [
    ...trades.map(trade => timeMs(trade?.at)),
    ...positions.map(position => timeMs(position?.openedAt))
  ].filter(value => value != null);
  if (!timed.length) return true;
  return timed.some(value => value >= startMs) || positions.length > 0 || trades.length > 0;
}

export function sleeveWindowReturn({
  sleeve,
  spec,
  now = Date.now(),
  seriesReturn = null,
  hourlyHistory = null,
  dailyHistory = null
} = {}) {
  if (seriesReturn?.available) {
    return {
      ...seriesReturn,
      method: "snapshots",
      methodLabel: "Kayıtlı anlık görüntüler",
      windowNote: null
    };
  }
  if (!sleeve || !spec || spec.id === "since_cost") return { available: false };
  const startMs = periodWindowStartMs(spec, now);
  const startedAt = sleeveActivityStartMs(sleeve);
  const startedInWindow = startedAt == null
    ? hasWindowActivity(sleeve, startMs) || finitePositive(sleeve.capital)
    : startedAt >= startMs;
  const priceSources = { hourlyHistory, dailyHistory };

  if ((spec.id === "24h" || spec.id === "1d") && !startedInWindow) {
    const ledgerReturn = ledgerWindowReturn(sleeve, spec, now, priceSources);
    if (ledgerReturn) return ledgerReturn;
  }

  if (startedInWindow) {
    const startReturn = sinceStartReturn(sleeve, spec, now, { startedInWindow: true });
    if (startReturn) {
      if ((spec.id === "24h" || spec.id === "1d") && hasWindowActivity(sleeve, startMs)) {
        const ledgerReturn = ledgerWindowReturn(sleeve, spec, now, priceSources);
        if (ledgerReturn && Number.isFinite(ledgerReturn.returnPct)) {
          return {
            ...ledgerReturn,
            windowNote: startReturn.windowNote,
            methodLabel: ledgerReturn.methodLabel
          };
        }
      }
      return startReturn;
    }
  }

  if (spec.id === "1w" || spec.id === "1m") {
    const ledgerReturn = ledgerWindowReturn(sleeve, spec, now, priceSources);
    if (ledgerReturn) return ledgerReturn;
    const startReturn = sinceStartReturn(sleeve, spec, now, { startedInWindow: startedAt == null || startedAt >= startMs });
    if (startReturn) {
      return {
        ...startReturn,
        methodLabel: startReturn.windowNote || SLEEVE_START_METHOD_LABEL
      };
    }
  }

  const fallback = sinceStartReturn(sleeve, spec, now, { startedInWindow });
  return fallback || { available: false };
}

export function combineSleeveWindowReturns(rows, now = Date.now()) {
  const list = (Array.isArray(rows) ? rows : []).filter(row => row?.available);
  if (!list.length || list.length !== (rows || []).length) return { available: false };
  const startValue = list.reduce((sum, row) => sum + (Number(row.startValue) || 0), 0);
  const endValue = list.reduce((sum, row) => sum + (Number(row.endValue) || 0), 0);
  if (!finitePositive(startValue) || !Number.isFinite(endValue)) return { available: false };
  const pnl = endValue - startValue;
  const notes = [...new Set(list.map(row => row.windowNote).filter(Boolean))];
  const methods = [...new Set(list.map(row => row.method).filter(Boolean))];
  const startCandidates = list.map(row => row.startAt).filter(Boolean).sort();
  return {
    available: true,
    startAt: startCandidates[0] || null,
    endAt: new Date(now).toISOString(),
    startValue: cents(startValue),
    endValue: cents(endValue),
    pnl: cents(pnl),
    returnPct: pctRound((pnl / startValue) * 100),
    method: methods.length === 1 ? methods[0] : "ledger",
    methodLabel: notes[0] || list[0].methodLabel || SLEEVE_LEDGER_METHOD_LABEL,
    windowNote: notes[0] || null
  };
}
