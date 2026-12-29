import { marketClock } from "./research-schedule.mjs";
import { DEFAULT_RISK_POLICY, normalizeRiskPolicy } from "./risk-policy.mjs";

export const PAPER_LEDGER_FILE = "paper-ledger.json";
const cents = value => Math.round(value * 100) / 100;
const qtyRound = value => Math.round(value * 1e6) / 1e6;

export function createPaperLedger(policy = DEFAULT_RISK_POLICY, saved = {}) {
  const risk = normalizeRiskPolicy(policy);
  const cashValue = Number(saved.cash);
  const positions = Array.isArray(saved.positions) ? saved.positions.filter(position =>
    typeof position?.symbol === "string" && Number.isFinite(position.quantity) && position.quantity > 0 &&
    Number.isFinite(position.averageEntry) && position.averageEntry > 0
  ).map(position => ({
    symbol: position.symbol,
    quantity: qtyRound(position.quantity),
    averageEntry: position.averageEntry,
    stop: Number.isFinite(position.stop) ? position.stop : null,
    target: Number.isFinite(position.target) ? position.target : null,
    lastPrice: Number.isFinite(position.lastPrice) ? position.lastPrice : position.averageEntry,
    openedAt: typeof position.openedAt === "string" ? position.openedAt : null,
    sessionDate: typeof position.sessionDate === "string" ? position.sessionDate : null,
    ...(position.entryFees > 0 ? { entryFees: position.entryFees } : {})
  })) : [];
  const trades = Array.isArray(saved.trades) ? saved.trades.filter(trade =>
    typeof trade?.symbol === "string" && ["buy", "sell", "stop"].includes(trade.side) &&
    Number.isFinite(trade.quantity) && Number.isFinite(trade.price)
  ).slice(0, 500) : [];
  const cash = Number.isFinite(cashValue) ? Math.max(0, cashValue) : risk.capital;
  const capital = recordedLedgerCapital(saved, risk, cash, positions, trades);
  const equityPeak = Number.isFinite(saved.equityPeak) ? saved.equityPeak : Math.max(capital, cash);
  const dayStartEquity = Number.isFinite(saved.dayStartEquity) ? saved.dayStartEquity : cash;
  return {
    schema: "atlas.paper-ledger.v1",
    capital: cents(capital),
    cash: cents(cash),
    positions,
    trades,
    dailyRealizedLoss: Number.isFinite(saved.dailyRealizedLoss) ? Math.max(0, saved.dailyRealizedLoss) : 0,
    equityPeak: cents(equityPeak),
    dayStartEquity: cents(dayStartEquity),
    date: typeof saved.date === "string" ? saved.date : null,
    tradesToday: Number.isInteger(saved.tradesToday) ? Math.max(0, saved.tradesToday) : 0,
    sessions: Array.isArray(saved.sessions) ? [...new Set(saved.sessions.filter(item => typeof item === "string"))] : [],
    riskBreaches: Number.isInteger(saved.riskBreaches) ? Math.max(0, saved.riskBreaches) : 0,
    dataGaps: Number.isInteger(saved.dataGaps) ? Math.max(0, saved.dataGaps) : 0,
    blockedEntriesOnStaleData: Number.isInteger(saved.blockedEntriesOnStaleData) ? Math.max(0, saved.blockedEntriesOnStaleData) : 0,
    updatedAt: typeof saved.updatedAt === "string" ? saved.updatedAt : null
  };
}

export function markLedgerToMarket(ledger, quotes = []) {
  const next = structuredClone(ledger);
  const bySymbol = new Map((quotes || []).map(quote => [quote.symbol, quote]));
  for (const position of next.positions) {
    const quote = bySymbol.get(position.symbol);
    if (quote && Number.isFinite(quote.price) && quote.price > 0) position.lastPrice = quote.price;
  }
  const equity = ledgerEquity(next);
  next.equityPeak = cents(Math.max(next.equityPeak, equity));
  next.updatedAt = new Date().toISOString();
  return next;
}

export function ledgerEquity(ledger) {
  const marked = (ledger.positions || []).reduce((sum, position) => {
    const price = Number.isFinite(position.lastPrice) ? position.lastPrice : position.averageEntry;
    return sum + position.quantity * price;
  }, 0);
  return cents((ledger.cash || 0) + marked);
}

export function ledgerExposure(ledger) {
  return cents((ledger.positions || []).reduce((sum, position) => {
    const price = Number.isFinite(position.lastPrice) ? position.lastPrice : position.averageEntry;
    return sum + position.quantity * price;
  }, 0));
}

// With `date`, only losses closed on that New York day count.
export function consecutiveLosingTrades(ledger, { date = null } = {}) {
  let count = 0;
  for (const trade of ledger?.trades || []) {
    if (trade.side !== "sell" && trade.side !== "stop") continue;
    if (date && marketClock(new Date(trade.at)).date !== date) break;
    if ((Number(trade.realizedPnl) || 0) < 0) count += 1;
    else break;
  }
  return count;
}

export function ledgerDrawdownPercent(ledger) {
  const equity = ledgerEquity(ledger);
  if (!(ledger.equityPeak > 0)) return 0;
  return Math.max(0, (ledger.equityPeak - equity) / ledger.equityPeak * 100);
}

export function rollLedgerDay(ledger, clock = marketClock()) {
  const next = structuredClone(ledger);
  if (next.date === clock.date) return next;
  next.date = clock.date;
  next.dailyRealizedLoss = 0;
  next.tradesToday = 0;
  next.dayStartEquity = ledgerEquity(next);
  return next;
}

export function recordLedgerSession(ledger, date) {
  const next = structuredClone(ledger);
  if (date && !next.sessions.includes(date)) next.sessions.push(date);
  return next;
}

export function applyLedgerOrder({ ledger, side, symbol, quantity, price, stop = null, target = null, reason = "", time = new Date().toISOString(), mode = "paper", fee = 0 }) {
  if (!["buy", "sell", "stop"].includes(side)) throw new Error("Desteklenmeyen işlem yönü");
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Adet pozitif olmalıdır");
  if (!Number.isFinite(price) || price <= 0) throw new Error("Fiyat pozitif olmalıdır");
  const next = structuredClone(ledger);
  const value = cents(quantity * price);
  const existing = next.positions.find(item => item.symbol === symbol);
  let realizedPnl = 0;
  const orderFee = fee > 0 ? cents(fee) : 0;

  if (side === "buy") {
    if (value > next.cash + 1e-8) throw new Error("Yetersiz paper nakit");
    if (existing) {
      const total = existing.quantity + quantity;
      existing.averageEntry = ((existing.quantity * existing.averageEntry) + value) / total;
      existing.quantity = qtyRound(total);
      existing.lastPrice = price;
      if (Number.isFinite(stop)) existing.stop = stop;
      if (Number.isFinite(target)) existing.target = target;
    } else {
      next.positions.push({
        symbol,
        quantity: qtyRound(quantity),
        averageEntry: price,
        stop: Number.isFinite(stop) ? stop : null,
        target: Number.isFinite(target) ? target : null,
        lastPrice: price,
        openedAt: time,
        sessionDate: marketClock(new Date(time)).date
      });
    }
    // The order value must fit the cash; the fee of a fill that already happened is still recorded.
    next.cash = cents(next.cash - value - orderFee);
    if (orderFee) {
      const position = next.positions.find(item => item.symbol === symbol);
      position.entryFees = cents((position.entryFees || 0) + orderFee);
    }
    next.tradesToday += 1;
  } else {
    if (!existing || quantity > existing.quantity + 1e-8) throw new Error("Satış adedi paper pozisyonu aşıyor");
    // The buy fee is charged to the result in proportion to the shares sold.
    const entryShare = existing.entryFees > 0 ? cents(existing.entryFees * Math.min(1, quantity / existing.quantity)) : 0;
    if (entryShare) existing.entryFees = cents(existing.entryFees - entryShare);
    realizedPnl = cents((price - existing.averageEntry) * quantity - entryShare - orderFee);
    existing.quantity = qtyRound(existing.quantity - quantity);
    existing.lastPrice = price;
    next.cash = cents(next.cash + value - orderFee);
    if (realizedPnl < 0) next.dailyRealizedLoss = cents(next.dailyRealizedLoss + Math.abs(realizedPnl));
    if (existing.quantity <= 1e-8) next.positions = next.positions.filter(item => item.symbol !== symbol);
  }

  next.trades.unshift({
    side: side === "stop" ? "stop" : side,
    symbol,
    quantity: qtyRound(quantity),
    price: cents(price),
    value,
    realizedPnl,
    ...(orderFee ? { fee: orderFee } : {}),
    reason,
    at: time,
    mode,
    execution: "paper"
  });
  next.trades = next.trades.slice(0, 500);
  const equity = ledgerEquity(next);
  next.equityPeak = cents(Math.max(next.equityPeak, equity));
  next.updatedAt = time;
  if (next.cash < 0) next.cash = 0;
  return next;
}

export function closeLedgerPosition(ledger, symbol, price, reason, time) {
  const position = ledger.positions.find(item => item.symbol === symbol);
  if (!position) return ledger;
  return applyLedgerOrder({
    ledger,
    side: reason === "stop" ? "stop" : "sell",
    symbol,
    quantity: position.quantity,
    price,
    reason,
    time
  });
}

function recordedLedgerCapital(saved, risk, cash, positions, trades) {
  const savedCapital = Number(saved?.capital);
  if (Number.isFinite(savedCapital) && savedCapital > 0) return savedCapital;
  if (!positions.length && !trades.length) {
    return Number.isFinite(Number(saved?.cash)) ? cash : risk.capital;
  }
  const cost = positions.reduce((sum, position) => sum + position.quantity * position.averageEntry, 0);
  const realized = trades.reduce((sum, trade) => {
    if (trade.side !== "sell" && trade.side !== "stop") return sum;
    return sum + (Number(trade.realizedPnl) || 0);
  }, 0);
  const inferred = cash + cost - realized;
  return inferred > 0 ? inferred : risk.capital;
}

function ledgerPolicy(capital) {
  const safeCapital = Number.isFinite(capital) && capital > 0 ? capital : DEFAULT_RISK_POLICY.capital;
  return {
    ...DEFAULT_RISK_POLICY,
    capital: safeCapital,
    maxOrderValue: Math.min(DEFAULT_RISK_POLICY.maxOrderValue, safeCapital)
  };
}

export function applyCapitalDelta(ledger, targetCapital) {
  const target = Number(targetCapital);
  if (!Number.isFinite(target) || target <= 0) {
    throw new Error("Sermaye pozitif ve sonlu bir sayı olmalıdır");
  }
  const recordedHint = Number.isFinite(ledger?.capital) && ledger.capital > 0 ? ledger.capital : DEFAULT_RISK_POLICY.capital;
  const current = createPaperLedger(ledgerPolicy(recordedHint), ledger || {});
  const empty = current.trades.length === 0 && current.positions.length === 0;
  if (empty) return createPaperLedger(ledgerPolicy(target));

  const recorded = Number.isFinite(current.capital) && current.capital > 0 ? current.capital : recordedHint;
  const delta = cents(target - recorded);
  if (delta === 0) {
    current.capital = cents(target);
    return current;
  }
  if (delta < 0 && current.cash + delta < -1e-8) {
    throw new Error("Sermaye azaltılamadı: paper nakit yetersiz. Açık paper pozisyonlarını kapatın veya Ayarlar’dan Paper bakiyesini sıfırla kullanın.");
  }

  const next = structuredClone(current);
  next.cash = cents(Math.max(0, next.cash + delta));
  next.capital = cents(target);
  next.dayStartEquity = cents(next.dayStartEquity + delta);
  const equity = ledgerEquity(next);
  next.equityPeak = cents(Math.max(next.equityPeak + delta, equity));
  next.updatedAt = new Date().toISOString();
  return next;
}

export function publicLedger(ledger, policy) {
  const equity = ledgerEquity(ledger);
  return {
    ...ledger,
    equity,
    exposure: ledgerExposure(ledger),
    drawdownPercent: Math.round(ledgerDrawdownPercent(ledger) * 100) / 100,
    capital: Number.isFinite(ledger?.capital) ? ledger.capital : (policy?.capital ?? null),
    execution: "paper",
    liveExecution: "locked"
  };
}
