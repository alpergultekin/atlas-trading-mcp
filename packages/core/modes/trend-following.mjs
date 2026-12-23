import { hold, normalizeDecision, usdQuotes, visibleSymbols } from "./contract.mjs";
import {
  atr,
  atrLevels,
  dailySeries,
  donchianHigh,
  donchianLow,
  ema,
  lastDailyPrice,
  rvol
} from "./daily-metrics.mjs";

const MIN_BARS = 200;
const ATR_STOP_MULT = 2.75;
const TARGET_R = 3.5;
const NEAR_HIGH_PCT = 1.8;
const MIN_RVOL = 1.0;

function trendSnapshot(series, quote) {
  const price = lastDailyPrice(series, quote);
  if (series.length < MIN_BARS || !(price > 0)) {
    return { ok: false, price, bars: series.length };
  }
  const closes = series.map(bar => bar.close);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const high20 = donchianHigh(series, 20);
  const low20 = donchianLow(series, 20);
  const atr14 = atr(series, 14);
  const volumeRatio = rvol(series);
  const aligned = Number.isFinite(ema50) && Number.isFinite(ema200) && price > ema50 && ema50 > ema200;
  const distHighPct = Number.isFinite(high20) && price > 0 ? (high20 - price) / price * 100 : null;
  const breakout = Number.isFinite(high20) && price >= high20 * 0.998;
  const continuation = Number.isFinite(distHighPct) && distHighPct <= NEAR_HIGH_PCT;
  const volumeOk = Number.isFinite(volumeRatio) && volumeRatio >= MIN_RVOL;
  return {
    ok: true,
    price,
    ema50,
    ema200,
    high20,
    low20,
    atr14,
    volumeRatio,
    aligned,
    distHighPct,
    breakout,
    continuation,
    volumeOk
  };
}

function trailingStop({ price, atr14, low20, ema50, currentStop }) {
  const atrStop = Number.isFinite(atr14) && atr14 > 0 ? price - ATR_STOP_MULT * atr14 : null;
  const candidates = [currentStop, atrStop, low20, ema50].filter(value => Number.isFinite(value) && value > 0);
  if (!candidates.length) return Number.isFinite(currentStop) ? currentStop : null;
  return Math.max(...candidates);
}

function manageOpenPosition({ position, series, quote }) {
  const snap = trendSnapshot(series, quote);
  const price = Number.isFinite(snap.price) ? snap.price : lastDailyPrice(series, quote);
  if (!(price > 0)) {
    return hold(`${position.symbol} trend takibi · güncel fiyat yok · pozisyon izleniyor`, position.symbol);
  }
  if (!snap.ok) {
    return hold(
      `${position.symbol} trend takibi · yeterli günlük mum yok (${series.length}/${MIN_BARS}) · pozisyon izleniyor`,
      position.symbol
    );
  }

  const trail = trailingStop({
    price,
    atr14: snap.atr14,
    low20: snap.low20,
    ema50: snap.ema50,
    currentStop: position.stop
  });

  if (Number.isFinite(position.stop) && price <= position.stop) {
    return [normalizeDecision({
      action: "sell",
      symbol: position.symbol,
      stop: position.stop,
      reason: `${position.symbol} trend takibi · başlangıç ATR stop tetiklendi`
    })];
  }
  if (Number.isFinite(trail) && price <= trail) {
    return [normalizeDecision({
      action: "sell",
      symbol: position.symbol,
      stop: trail,
      reason: `${position.symbol} trend takibi · izleyen stop tetiklendi`
    })];
  }
  if (Number.isFinite(snap.low20) && price <= snap.low20) {
    return [normalizeDecision({
      action: "sell",
      symbol: position.symbol,
      stop: snap.low20,
      reason: `${position.symbol} trend takibi · 20 günlük Donchian dip kırıldı`
    })];
  }
  if (Number.isFinite(snap.ema50) && price < snap.ema50) {
    return [normalizeDecision({
      action: "sell",
      symbol: position.symbol,
      stop: snap.ema50,
      reason: `${position.symbol} trend takibi · EMA50 altına kapanış · trend bozuldu`
    })];
  }

  return [normalizeDecision({
    action: "hold",
    symbol: position.symbol,
    stop: trail,
    target: position.target,
    reason: `${position.symbol} trend takibi paper pozisyon açık · izleyen stop ve EMA50 izleniyor`
  })];
}

export const trendFollowingMode = {
  id: "trend_following",
  label: "Trend takibi",
  timeframe: "1d",
  active: true,
  comingSoon: false,
  decide({ bars = {}, dailyBars = {}, quotes, positions = [], policy, candidates = [] }) {
    if (positions.length) {
      const position = positions[0];
      const series = dailySeries(dailyBars, bars, position.symbol);
      const quote = usdQuotes(quotes).find(item => item.symbol === position.symbol);
      return manageOpenPosition({ position, series, quote });
    }

    const quotesBySymbol = new Map(usdQuotes(quotes).map(quote => [quote.symbol, quote]));
    const candidateMap = new Map((candidates || []).map(item => [item.symbol, item]));
    const ranked = [];
    let sawHistory = false;
    let maxBars = 0;

    for (const symbol of visibleSymbols(quotes, policy)) {
      const series = dailySeries(dailyBars, bars, symbol);
      maxBars = Math.max(maxBars, series.length);
      const quote = quotesBySymbol.get(symbol);
      const snap = trendSnapshot(series, quote);
      if (!snap.ok) continue;
      sawHistory = true;
      if (!snap.aligned || !(snap.breakout || snap.continuation) || !snap.volumeOk) continue;

      const screened = candidateMap.get(symbol);
      const score = Number.isFinite(screened?.score) ? screened.score : (snap.breakout ? 72 : 64);
      if (score < 50) continue;

      const levels = atrLevels(snap.price, snap.atr14, { stopMult: ATR_STOP_MULT, targetMult: ATR_STOP_MULT * TARGET_R });
      const donchianStop = Number.isFinite(snap.low20) ? snap.low20 : levels.stop;
      const stop = Math.min(levels.stop, donchianStop);
      const risk = snap.price - stop;
      const target = risk > 0 ? snap.price + TARGET_R * risk : levels.target;
      ranked.push({
        symbol,
        price: snap.price,
        score: score + (snap.breakout ? 6 : 2) + Math.max(0, (snap.volumeRatio || 1) - 1) * 4,
        stop,
        target,
        reason: snap.breakout
          ? `Trend takibi · EMA50/EMA200 hizalı 20 gün kırılımı · RVOL ${snap.volumeRatio.toFixed(2)}`
          : `Trend takibi · EMA50/EMA200 hizalı devam · 20 gün zirvesine %${(snap.distHighPct ?? 0).toFixed(2)} · RVOL ${snap.volumeRatio.toFixed(2)}`
      });
    }

    if (!sawHistory) {
      return hold(`Trend takibi · yeterli günlük mum yok (en az ${MIN_BARS} bar gerekir, görülen ${maxBars})`);
    }
    if (!ranked.length) {
      return hold("Trend takibi · EMA50/EMA200 hizası, 20 gün kırılımı veya hacim teyidi yok");
    }
    ranked.sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
    const selected = ranked[0];
    return [normalizeDecision({
      action: "buy",
      symbol: selected.symbol,
      stop: selected.stop,
      target: selected.target,
      reason: selected.reason
    })];
  }
};
