import { extendedSessionBars, hold, lastPrice, normalizeDecision, sessionBars, usdQuotes, visibleSymbols } from "./contract.mjs";
import { recentMomentum, sessionMean } from "./samples.mjs";
import { isConvictionEnabled, isExtendedHoursEnabled } from "../risk-policy.mjs";

const ENTRY_MOMENTUM = 0.08;
const EXIT_MOMENTUM = -0.10;
const MAX_SLEEVE_SLOTS = 5;
const MAX_NEW_ENTRIES_PER_CYCLE = 2;
const DEFAULT_STOP_PCT = 1.5;
const SHORT_MA_BARS = 5;

function closeOf(bar) {
  const value = bar?.close ?? bar?.price;
  return Number.isFinite(value) && value > 0 ? value : null;
}

function shortAverage(bars) {
  const window = (bars || []).slice(-SHORT_MA_BARS);
  return sessionMean(window);
}

function twoBarSlope(bars) {
  if (!Array.isArray(bars) || bars.length < 2) return null;
  const prev = closeOf(bars.at(-2));
  const last = closeOf(bars.at(-1));
  if (!(prev > 0) || !(last > 0)) return null;
  return (last / prev - 1) * 100;
}

function momentumPercent(bars, at) {
  const recent = recentMomentum(bars, at);
  if (recent && Number.isFinite(recent.percent)) return recent.percent;
  const slope = twoBarSlope(bars);
  return Number.isFinite(slope) ? slope : null;
}

function stopPercent(policy) {
  const configured = Number.isFinite(policy?.stopLossPercent) && policy.stopLossPercent > 0
    ? policy.stopLossPercent
    : DEFAULT_STOP_PCT;
  return Math.min(configured, DEFAULT_STOP_PCT);
}

export function aggressiveMomentumMaxSlots(policy) {
  const openCap = Number.isFinite(policy?.maxOpenPositions) && policy.maxOpenPositions > 0
    ? policy.maxOpenPositions
    : MAX_SLEEVE_SLOTS;
  const requested = isConvictionEnabled(policy)
    ? (Number.isFinite(policy?.maxConcurrentPositions) && policy.maxConcurrentPositions > 0
      ? policy.maxConcurrentPositions
      : 1)
    : Math.min(openCap, MAX_SLEEVE_SLOTS);
  return Math.max(0, Math.min(requested, openCap, MAX_SLEEVE_SLOTS));
}

function snapshotSymbol({ symbol, bars, quote, clock, extended }) {
  const symbolBars = extended ? extendedSessionBars(bars, symbol, clock) : sessionBars(bars, symbol, clock?.date);
  const price = lastPrice(symbolBars, quote);
  const at = quote?.capturedAt || symbolBars.at(-1)?.time;
  const momentum = momentumPercent(symbolBars, at);
  const average = shortAverage(symbolBars);
  const slope = twoBarSlope(symbolBars);
  const aboveAverage = Number.isFinite(average) && price >= average;
  const rising = Number.isFinite(slope) && slope > 0;
  return {
    symbol,
    price,
    momentum,
    average,
    slope,
    bars: symbolBars,
    trendUp: aboveAverage || rising,
    trendDown: Number.isFinite(average) && price < average
  };
}

function exitReason({ position, snap, stopPct }) {
  const price = snap?.price;
  const momentum = snap?.momentum;
  const stop = Number.isFinite(position.stop)
    ? position.stop
    : (Number.isFinite(position.averageEntry) ? position.averageEntry * (1 - stopPct / 100) : null);
  const target = Number.isFinite(position.target)
    ? position.target
    : (Number.isFinite(position.averageEntry) ? position.averageEntry * (1 + 2 * stopPct / 100) : null);

  if (Number.isFinite(price) && Number.isFinite(stop) && price <= stop) {
    return `Agresif momentum stop tetiklendi · hızlı paper çıkış`;
  }
  if (Number.isFinite(price) && Number.isFinite(target) && price >= target) {
    return `Agresif momentum hedefe ulaştı · hızlı paper çıkış`;
  }
  if (Number.isFinite(momentum) && momentum <= EXIT_MOMENTUM) {
    return `Agresif momentum zayıfladı (${momentum.toFixed(2)}%) · hızlı paper çıkış`;
  }
  if (snap?.trendDown && Number.isFinite(momentum) && momentum < 0) {
    return `Agresif momentum kısa trendin altına indi (${momentum.toFixed(2)}%) · hızlı paper çıkış`;
  }
  return null;
}

export const aggressiveMomentumMode = {
  id: "aggressive_momentum",
  label: "Agresif Trend & Momentum",
  timeframe: "5m",
  active: true,
  comingSoon: false,
  riskLevel: "high",
  decide({ bars = {}, quotes, positions = [], policy, clock }) {
    const minute = clock?.minute;
    const end = clock?.early ? 780 : 960;
    const extended = isExtendedHoursEnabled(policy) && clock?.extendedHoursEnabled !== false;
    if (!clock || minute == null) return hold("Seans saati yok");
    if (!extended && (minute < 570 || minute >= end)) return hold("Agresif Trend & Momentum · normal seans dışında bekleniyor");
    if (extended && (clock.phase === "closed" || clock.tradable === false)) return hold("Agresif Trend & Momentum · piyasa kapalı, bekleniyor");

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const held = Array.isArray(positions) ? positions : [];
    const heldSymbols = new Set(held.map(position => position.symbol).filter(Boolean));
    const stopPct = stopPercent(policy);
    const decisions = [];

    const snapshots = new Map();
    const symbols = new Set([
      ...visibleSymbols(quotes, policy),
      ...heldSymbols
    ]);
    for (const symbol of symbols) {
      snapshots.set(symbol, snapshotSymbol({
        symbol,
        bars,
        quote: quotesBySymbol.get(symbol),
        clock,
        extended
      }));
    }

    for (const position of held) {
      const snap = snapshots.get(position.symbol);
      const reason = exitReason({ position, snap, stopPct });
      if (!reason) continue;
      decisions.push(normalizeDecision({
        action: "sell",
        symbol: position.symbol,
        stop: position.stop,
        target: position.target,
        reason
      }));
    }

    const exiting = new Set(decisions.filter(item => item.action === "sell").map(item => item.symbol));
    const remainingHeld = held.filter(position => !exiting.has(position.symbol)).length;
    const maxSlots = aggressiveMomentumMaxSlots(policy);
    const availableSlots = Math.max(0, maxSlots - remainingHeld);
    const entryBudget = Math.min(availableSlots, MAX_NEW_ENTRIES_PER_CYCLE);

    const ranked = [];
    if (entryBudget > 0) {
      for (const symbol of visibleSymbols(quotes, policy)) {
        if (heldSymbols.has(symbol)) continue;
        const snap = snapshots.get(symbol);
        if (!(snap?.price > 0) || !Number.isFinite(snap.momentum)) continue;
        if (snap.momentum < ENTRY_MOMENTUM || !snap.trendUp) continue;
        const trendStrength = (Number.isFinite(snap.slope) ? Math.max(0, snap.slope) : 0)
          + (Number.isFinite(snap.average) && snap.average > 0 ? Math.max(0, (snap.price / snap.average - 1) * 100) : 0);
        ranked.push({
          ...snap,
          score: snap.momentum + trendStrength
        });
      }
      ranked.sort((a, b) => b.score - a.score || b.momentum - a.momentum || a.symbol.localeCompare(b.symbol));
    }

    for (const candidate of ranked.slice(0, entryBudget)) {
      const slopeText = Number.isFinite(candidate.slope) ? `${candidate.slope.toFixed(2)}%` : "yok";
      decisions.push(normalizeDecision({
        action: "buy",
        symbol: candidate.symbol,
        stop: candidate.price * (1 - stopPct / 100),
        target: candidate.price * (1 + 2 * stopPct / 100),
        reason: `Agresif momentum ${candidate.momentum.toFixed(2)}% · kısa trend eğimi ${slopeText} · hızlı paper giriş`
      }));
    }

    if (decisions.length) return decisions;
    if (held.length) {
      return hold(
        `${held[0].symbol} agresif momentum paper pozisyon açık · ${held.length}/${maxSlots} slot izleniyor`,
        held[0].symbol
      );
    }
    return hold(ranked.length || snapshots.size
      ? "Agresif Trend & Momentum · eşik üstü kısa ivme ve yükselen trend yok"
      : "Agresif Trend & Momentum · yeterli fiyat örneği yok");
  }
};
