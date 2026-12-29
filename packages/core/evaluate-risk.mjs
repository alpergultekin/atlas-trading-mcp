import { consecutiveLosingTrades, ledgerDrawdownPercent, ledgerEquity, ledgerExposure } from "./paper-ledger.mjs";
import { planBuySize } from "./quant-math.mjs";
import { normalizeRiskPolicy, SYMBOL_PATTERN } from "./risk-policy.mjs";
import { ATLAS_QUOTE_MAX_AGE_MS } from "./snapshot-status.mjs";

const MAX_QUOTE_AGE_MS = ATLAS_QUOTE_MAX_AGE_MS;
const MAX_YAHOO_QUOTE_AGE_MS = 12 * 60_000;

function check(checks, reasons, name, passed, reason) {
  checks.push({ name, passed: Boolean(passed) });
  if (!passed && reason) reasons.push(reason);
  return Boolean(passed);
}

function quoteFor(quotes, symbol) {
  const list = Array.isArray(quotes?.snapshot?.quotes) ? quotes.snapshot.quotes
    : Array.isArray(quotes?.quotes) ? quotes.quotes
    : Array.isArray(quotes) ? quotes : [];
  return list.find(item => item?.symbol === symbol && (item.currency == null || item.currency === "USD") && Number.isFinite(item.price) && item.price > 0) || null;
}

function dataAgeMs(quotes, clockNow) {
  if (Number.isFinite(quotes?.ageMs)) return quotes.ageMs;
  const captured = Date.parse(quotes?.snapshot?.capturedAt || quotes?.capturedAt || "");
  if (!Number.isFinite(captured) || !Number.isFinite(clockNow)) return null;
  return Math.max(0, clockNow - captured);
}

function maxQuoteAgeMs(quotes) {
  if (Number.isFinite(quotes?.maxAgeMs) && quotes.maxAgeMs > 0) return quotes.maxAgeMs;
  if (quotes?.dataSource === "yahoo-extended") return MAX_YAHOO_QUOTE_AGE_MS;
  return MAX_QUOTE_AGE_MS;
}

function isFresh(quotes, clockNow) {
  if (!quotes) return false;
  if (quotes.connected === false || quotes.stale === true) return false;
  const age = dataAgeMs(quotes, clockNow);
  if (age == null) return quotes.connected === true && quotes.stale !== true;
  return age <= maxQuoteAgeMs(quotes);
}

// The snapshot's age is that of its newest quote; a thinly traded symbol in it can be much older.
function quoteIsCurrent(quote, quotes, clockNow) {
  const captured = Date.parse(quote?.capturedAt || "");
  if (!Number.isFinite(captured) || !Number.isFinite(clockNow)) return true;
  const fromYahoo = quote.origin === "yahoo" || quote.source === "yahoo-extended";
  return clockNow - captured <= (fromYahoo ? MAX_YAHOO_QUOTE_AGE_MS : maxQuoteAgeMs(quotes));
}

function visibleUsdSymbols(quotes) {
  const list = Array.isArray(quotes?.snapshot?.quotes) ? quotes.snapshot.quotes
    : Array.isArray(quotes?.quotes) ? quotes.quotes
    : Array.isArray(quotes) ? quotes : [];
  return list.filter(item => item?.currency === "USD" || item?.market === "US").map(item => item.symbol);
}

export function sizeBuyQuantity({ price, stop, target, ledger, policy }) {
  const risk = normalizeRiskPolicy(policy);
  const equity = ledgerEquity(ledger);
  const exposure = ledgerExposure(ledger);
  const dailyLossLimit = risk.capital * risk.maxDailyLossPercent / 100;
  const remainingLoss = Math.max(0, dailyLossLimit - (ledger.dailyRealizedLoss || 0));
  const stopDistance = Number.isFinite(stop) && stop > 0 && stop < price ? price - stop : price * risk.stopLossPercent / 100;
  const maxExposureValue = equity * risk.maxTotalExposurePercent / 100;
  const remainingExposure = Math.max(0, maxExposureValue - exposure);
  const sizing = planBuySize({ price, stop, target, ledger, policy: risk });
  const riskPerTrade = equity * sizing.appliedRiskPct / 100;
  const notional = Math.min(
    ledger.cash,
    risk.maxOrderValue,
    remainingExposure,
    stopDistance > 0 ? remainingLoss / (stopDistance / price) : 0,
    stopDistance > 0 ? riskPerTrade / (stopDistance / price) : 0
  );
  if (!(price > 0) || !(notional > 0)) return 0;
  return Math.floor(notional / price * 1_000_000) / 1_000_000;
}

export function evaluateRisk({ decision = {}, ledger, policy, quotes, clock, regime } = {}) {
  const checks = [];
  const reasons = [];
  let risk;
  try {
    risk = normalizeRiskPolicy(policy);
  } catch (error) {
    return { allowed: false, quantity: 0, reasons: [error.message], checks: [{ name: "policy", passed: false }] };
  }

  const action = decision.action || "hold";
  const symbol = typeof decision.symbol === "string" ? decision.symbol.toUpperCase() : "";
  const now = Number.isFinite(clock?.now) ? clock.now : Date.now();
  const age = dataAgeMs(quotes, now);
  const quote = quoteFor(quotes, symbol);
  const price = Number.isFinite(decision.price) ? decision.price : quote?.price;
  const position = ledger?.positions?.find(item => item.symbol === symbol) || null;
  const isEntry = action === "buy";
  const isExit = action === "sell";

  if (action === "hold") {
    check(checks, reasons, "hold", true);
    return { allowed: true, quantity: 0, reasons: [], checks, price: price ?? null, dataAgeMs: age };
  }

  check(checks, reasons, "action", ["buy", "sell"].includes(action), "Karar yönü geçersiz");
  check(checks, reasons, "symbol", SYMBOL_PATTERN.test(symbol), "Sembol geçersiz");

  const killBlocked = Boolean(risk.killSwitch) && isEntry;
  check(checks, reasons, "killSwitch", !killBlocked, "Kill Switch açık · yeni giriş yok");

  const fresh = isFresh(quotes, now) && quoteIsCurrent(quote, quotes, now);
  if (isEntry) check(checks, reasons, "dataFreshness", fresh, "Veri eski veya yok · yeni giriş yok");
  else check(checks, reasons, "dataFreshness", Boolean(quote) || Number.isFinite(price), "Çıkış için güncel fiyat yok");

  const visible = visibleUsdSymbols(quotes);
  const symbolAllowed = !isEntry
    || (risk.allowedSymbols.length ? risk.allowedSymbols.includes(symbol) : (visible.length === 0 || visible.includes(symbol)));
  check(checks, reasons, "allowedSymbol", isExit || symbolAllowed, "Sembol izin listesinde değil");

  if (isEntry) {
    const dailyLossLimit = risk.capital * risk.maxDailyLossPercent / 100;
    check(checks, reasons, "dailyLoss", (ledger?.dailyRealizedLoss || 0) < dailyLossLimit, "Günlük zarar limiti aşıldı");
    check(checks, reasons, "maxDrawdown", ledgerDrawdownPercent(ledger || { cash: 0, positions: [], equityPeak: 1 }) < risk.maxDrawdownPercent, "Azami düşüş limiti aşıldı");
    check(checks, reasons, "maxTradesPerDay", (ledger?.tradesToday || 0) < risk.maxTradesPerDay, "Günlük işlem sayısı limiti aşıldı");
    const openCount = ledger?.positions?.length || 0;
    const alreadyOpen = Boolean(position);
    check(checks, reasons, "maxOpenPositions", alreadyOpen || openCount < risk.maxOpenPositions, "Azami açık pozisyon sayısına ulaşıldı");
    check(checks, reasons, "duplicatePosition", !alreadyOpen, "Bu sembolde zaten açık pozisyon var");
    // Paper sleeves start each New York day with a clean streak; other sleeves stay locked until reset.
    const dailyStreak = policy?.lossStreakResetsDaily === true && Boolean(clock?.date);
    const lossStreak = consecutiveLosingTrades(ledger, { date: dailyStreak ? clock.date : null });
    check(checks, reasons, "consecutiveLosses", lossStreak < risk.maxConsecutiveLosses, `Ardışık zarar freni · ${risk.maxConsecutiveLosses} kayıptan sonra ${dailyStreak ? "bugün " : ""}yeni giriş yok`);
    const riskOffBlocked = Boolean(risk.blockEntriesInRiskOff) && regime === "risk_off";
    check(checks, reasons, "riskOff", !riskOffBlocked, "Piyasa rejimi risk-off · yeni giriş yok");
  }

  if (isExit) {
    check(checks, reasons, "position", Boolean(position), "Kapatılacak paper pozisyon yok");
  }

  const stop = Number.isFinite(decision.stop) ? decision.stop : (Number.isFinite(price) ? price * (1 - risk.stopLossPercent / 100) : null);
  if (isEntry) {
    const stopOk = Number.isFinite(price) && price > 0 && Number.isFinite(stop) && stop > 0 && stop < price;
    check(checks, reasons, "stopLoss", stopOk, "Stop seviyesi geçersiz");
  }

  let quantity = 0;
  if (isExit && position) {
    quantity = Number.isFinite(decision.quantity) && decision.quantity > 0 ? Math.min(decision.quantity, position.quantity) : position.quantity;
  } else if (isEntry && Number.isFinite(price) && price > 0) {
    quantity = Number.isFinite(decision.quantity) && decision.quantity > 0
      ? decision.quantity
      : sizeBuyQuantity({ price, stop, target: decision.target, ledger, policy: risk });
    const orderValue = quantity * price;
    check(checks, reasons, "maxOrderValue", orderValue <= risk.maxOrderValue + 1e-8, "Emir üst sınırı aşıldı");
    check(checks, reasons, "cash", orderValue <= (ledger?.cash || 0) + 1e-8, "Yetersiz paper nakit");
    const nextExposure = ledgerExposure(ledger || { positions: [] }) + orderValue;
    const equity = ledgerEquity(ledger || { cash: 0, positions: [] });
    const exposureLimit = equity * risk.maxTotalExposurePercent / 100;
    check(checks, reasons, "maxTotalExposure", nextExposure <= exposureLimit + 1e-6, "Toplam maruziyet limiti aşıldı");
    check(checks, reasons, "quantity", quantity > 0, "Risk bütçesi bu emir için yetersiz");
  }

  const allowedDecision = reasons.length === 0 && (action === "hold" || quantity > 0);
  return {
    allowed: allowedDecision,
    quantity: allowedDecision ? quantity : 0,
    reasons,
    checks,
    price: Number.isFinite(price) ? price : null,
    stop: Number.isFinite(stop) ? stop : null,
    dataAgeMs: age
  };
}

export function evaluateProtectiveExits({ ledger, policy, quotes, defaultStop = true }) {
  const risk = normalizeRiskPolicy(policy);
  const exits = [];
  for (const position of ledger.positions || []) {
    const quote = quoteFor(quotes, position.symbol);
    if (!quote) continue;
    if (!defaultStop && !Number.isFinite(position.stop)) continue;
    const stop = Number.isFinite(position.stop) ? position.stop : position.averageEntry * (1 - risk.stopLossPercent / 100);
    if (quote.price <= stop) {
      exits.push({ action: "sell", symbol: position.symbol, price: quote.price, quantity: position.quantity, reason: "stop", stop });
    } else if (Number.isFinite(position.target) && quote.price >= position.target) {
      exits.push({ action: "sell", symbol: position.symbol, price: quote.price, quantity: position.quantity, reason: "target", stop });
    }
  }
  return exits;
}
