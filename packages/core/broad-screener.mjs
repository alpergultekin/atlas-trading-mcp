import { projectSessionVolume } from "./intraday-volume.mjs";
import { atr, ema, periodReturn, rvol, sma, tightnessRatio, validDailyBars } from "./modes/daily-metrics.mjs";
import { loadDailyBars } from "./market-history.mjs";
import { classifyMarketRegime } from "./stock-screener.mjs";
import {
  DAY_TRADE_UNIVERSE,
  HIGH_BETA_SYMBOLS,
  fallbackShortlistForMode,
  isUsSymbol,
  uniqueUsSymbols,
  universeForMode
} from "./us-universe.mjs";

export const BROAD_SCREEN_TTL_MS = 20 * 60_000;
export const BROAD_SCREEN_CONCURRENCY = 5;
export const SHORTLIST_MIN = 12;
export const SHORTLIST_MAX = 15;

const HIGH_BETA = new Set(HIGH_BETA_SYMBOLS);
const DAY_SET = new Set(DAY_TRADE_UNIVERSE);
const DEFENSIVE_ETFS = new Set(["XLV", "XLP", "XLU", "TLT", "GLD"]);

const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

async function mapPool(items, limit, mapper) {
  const out = new Array(items.length);
  let index = 0;
  async function worker() {
    while (index < items.length) {
      const current = index;
      index += 1;
      out[current] = await mapper(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) || 0 }, () => worker()));
  return out;
}

function lastClose(bars) {
  return validDailyBars(bars).at(-1)?.close ?? null;
}

function avgVolume(bars, length = 20) {
  const volumes = validDailyBars(bars).map(bar => bar.volume).filter(value => Number.isFinite(value) && value > 0);
  if (volumes.length < 5) return null;
  const slice = volumes.slice(-length);
  return slice.reduce((sum, value) => sum + value, 0) / slice.length;
}

export function computeScreenMetrics(bars, benchmarkBars = []) {
  const series = validDailyBars(bars);
  const price = lastClose(series);
  if (series.length < 50 || !(price > 0)) {
    return { valid: false, price, bars: series.length };
  }
  const closes = series.map(bar => bar.close);
  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const sma200 = sma(closes, 200);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const ret5 = periodReturn(series, 5);
  const ret20 = periodReturn(series, 20);
  const ret50 = periodReturn(series, 50);
  const bench = validDailyBars(benchmarkBars);
  const benchRet5 = bench.length > 5 ? periodReturn(bench, 5) : 0;
  const benchRet20 = bench.length > 20 ? periodReturn(bench, 20) : 0;
  const benchRet50 = bench.length > 50 ? periodReturn(bench, 50) : 0;
  const high20 = Math.max(...series.slice(-20).map(bar => bar.high));
  const high50 = Math.max(...series.slice(-50).map(bar => bar.high));
  const atr14 = atr(series, 14);
  const tightness = tightnessRatio(series);
  const volumeRatio = rvol(series);
  const liquidity = avgVolume(series);
  const atrPct = atr14 > 0 && price > 0 ? atr14 / price * 100 : null;
  const aligned = Number.isFinite(sma20) && Number.isFinite(sma50) && price > sma20 && sma20 > sma50;
  const recovering = Number.isFinite(sma20) && Number.isFinite(sma50) && price > sma50 && price >= sma20 * 0.98 && sma20 >= sma50 * 0.99;
  return {
    valid: true,
    price: round(price, 4),
    sma20: round(sma20, 4),
    sma50: round(sma50, 4),
    sma200: round(sma200, 4),
    ema50: round(ema50, 4),
    ema200: round(ema200, 4),
    bars: series.length,
    ret5: round(ret5, 2),
    ret20: round(ret20, 2),
    ret50: round(ret50, 2),
    rs5: round((ret5 ?? 0) - (benchRet5 ?? 0), 2),
    rs20: round((ret20 ?? 0) - (benchRet20 ?? 0), 2),
    rs50: round((ret50 ?? 0) - (benchRet50 ?? 0), 2),
    high20: round(high20, 4),
    high50: round(high50, 4),
    distHigh20: round((high20 - price) / price * 100, 2),
    distHigh50: round((high50 - price) / price * 100, 2),
    tightness: round(tightness, 3),
    rvol: round(volumeRatio, 2),
    atrPct: round(atrPct, 2),
    avgVolume: Number.isFinite(liquidity) ? Math.round(liquidity) : null,
    aligned,
    recovering
  };
}

function liquidityScore(metrics) {
  if (!Number.isFinite(metrics.avgVolume)) return 0.4;
  if (metrics.avgVolume >= 8_000_000) return 1;
  if (metrics.avgVolume >= 2_000_000) return 0.8;
  if (metrics.avgVolume >= 700_000) return 0.55;
  return 0.25;
}

function atrHealth(metrics) {
  if (!Number.isFinite(metrics.atrPct)) return 0.4;
  if (metrics.atrPct >= 1 && metrics.atrPct <= 6) return 1;
  if (metrics.atrPct > 6 && metrics.atrPct <= 9) return 0.55;
  if (metrics.atrPct < 1) return 0.45;
  return 0.2;
}

function proximityScore(distancePct) {
  if (!Number.isFinite(distancePct)) return 0;
  if (distancePct <= 0) return 0.78;
  if (distancePct <= 1.5) return 1;
  if (distancePct <= 3) return 0.82;
  if (distancePct <= 6) return 0.5;
  return clamp(1 - distancePct / 20, 0, 0.35);
}

function scoreSwing(metrics) {
  const reasons = [];
  let score = 20;
  if (metrics.aligned) {
    score += 28;
    reasons.push("Fiyat SMA20 üzerinde ve SMA20, SMA50 üzerinde; çok günlük yükseliş trendi duruyor.");
  } else if (metrics.recovering) {
    score += 18;
    reasons.push("Fiyat SMA50 üzerinde toparlanıyor; yükseliş trendine dönüş izleniyor.");
  } else {
    reasons.push("SMA20/SMA50 trend hizası henüz yok.");
  }
  const pullback = Number.isFinite(metrics.sma20) && metrics.price >= metrics.sma20 * 0.97 && metrics.price <= metrics.sma20 * 1.035;
  if (pullback) {
    score += 18;
    reasons.push("Fiyat SMA20 yakınına geri çekilmiş; kontrollü pullback izleniyor.");
  }
  if (Number.isFinite(metrics.rs20) && metrics.rs20 > 0) {
    score += clamp(metrics.rs20, 0, 12);
    reasons.push(`SPY'ye göre göreli güç pozitif (${metrics.rs20} puan).`);
  } else if (Number.isFinite(metrics.rs20)) {
    reasons.push("Göreli güç SPY'nin gerisinde.");
  }
  score += atrHealth(metrics) * 10;
  score += liquidityScore(metrics) * 10;
  if (atrHealth(metrics) >= 0.8) reasons.push("ATR ve likidite swing için sağlıklı aralıkta.");
  return { score: Math.round(clamp(score, 0, 100)), reasons, passed: metrics.aligned || metrics.recovering };
}

function scoreBreakout(metrics) {
  const reasons = [];
  let score = 18;
  const tight = Number.isFinite(metrics.tightness) && metrics.tightness <= 0.85;
  if (tight) {
    score += 24;
    reasons.push("Son günlerde fiyat aralığı daraldı; kırılım öncesi sıkışma izleniyor.");
  } else if (Number.isFinite(metrics.tightness)) {
    reasons.push("Fiyat aralığı henüz yeterince sıkı değil.");
  }
  const nearHigh = Math.min(metrics.distHigh20 ?? 99, metrics.distHigh50 ?? 99);
  score += proximityScore(nearHigh) * 22;
  if (nearHigh <= 3) reasons.push("Fiyat 20/50 günlük zirveye yakın; kırılım mesafesi kısa.");
  else if (Number.isFinite(nearHigh)) reasons.push(`Kırılım seviyesine uzaklık %${nearHigh}.`);
  if (Number.isFinite(metrics.rvol) && metrics.rvol >= 1) {
    score += clamp((metrics.rvol - 0.8) * 12, 4, 16);
    reasons.push(`Göreli hacim yükseliyor (RVOL ${metrics.rvol}).`);
  } else if (Number.isFinite(metrics.rvol)) {
    reasons.push(`Göreli hacim henüz teyit vermiyor (RVOL ${metrics.rvol}).`);
  }
  if (metrics.aligned || metrics.price > metrics.sma50) {
    score += 12;
    reasons.push("Trend yapıcı; fiyat orta vadeli ortalamanın üzerinde.");
  }
  return { score: Math.round(clamp(score, 0, 100)), reasons, passed: tight || nearHigh <= 4 };
}

function scoreSector(metrics, symbol, regime) {
  const reasons = [];
  let score = 22;
  const multi = (metrics.rs5 ?? 0) * 0.25 + (metrics.rs20 ?? 0) * 0.5 + (metrics.rs50 ?? 0) * 0.25;
  score += clamp(multi + 8, 0, 28);
  if (multi > 0) reasons.push(`Çok ufuklu göreli güç SPY'nin önünde (${round(multi, 2)} puan).`);
  else reasons.push("Göreli güç henüz SPY'nin önünde değil.");
  if (metrics.aligned) {
    score += 18;
    reasons.push("ETF fiyatı SMA20/SMA50 ile hizalı.");
  } else if (metrics.price > metrics.sma50) {
    score += 8;
    reasons.push("ETF SMA50 üzerinde; trend kısmen yapıcı.");
  }
  if (regime === "risk_off" && DEFENSIVE_ETFS.has(symbol)) {
    score += 12;
    reasons.push("Risk-off rejimde savunmacı ETF uyumu var.");
  } else if (regime === "risk_on" && !DEFENSIVE_ETFS.has(symbol)) {
    score += 8;
    reasons.push("Risk-on rejimde büyüme/sektör ETF'si rotasyona uyuyor.");
  } else {
    reasons.push("Piyasa rejimi nötr; ETF izlenebilir ama teyit beklenmeli.");
  }
  return { score: Math.round(clamp(score, 0, 100)), reasons, passed: metrics.price > (metrics.sma50 || 0) || regime === "risk_off" };
}

function scoreMomentum(metrics, symbol) {
  const reasons = [];
  let score = 16;
  if (HIGH_BETA.has(symbol)) {
    score += 12;
    reasons.push("Yüksek beta / likit momentum liderleri arasında.");
  }
  if (Number.isFinite(metrics.ret5) && metrics.ret5 > 0) {
    score += clamp(metrics.ret5 * 2.2, 0, 18);
    reasons.push(`Kısa dönem 5 günlük ivme pozitif (%${metrics.ret5}).`);
  }
  if (Number.isFinite(metrics.ret20) && metrics.ret20 > 0) {
    score += clamp(metrics.ret20 * 0.8, 0, 16);
    reasons.push(`20 günlük momentum güçlü (%${metrics.ret20}).`);
  }
  if (Number.isFinite(metrics.rvol) && metrics.rvol >= 1.15) {
    score += 14;
    reasons.push(`Hacim artışı var (RVOL ${metrics.rvol}).`);
  } else if (Number.isFinite(metrics.rvol) && metrics.rvol >= 1) {
    score += 8;
    reasons.push(`Göreli hacim ortalama üstünde (RVOL ${metrics.rvol}).`);
  }
  const nearHigh = Math.min(metrics.distHigh20 ?? 99, metrics.distHigh50 ?? 99);
  score += proximityScore(nearHigh) * 16;
  if (nearHigh <= 3) reasons.push("Fiyat yakın dönem zirvesine yakın.");
  score += liquidityScore(metrics) * 8;
  return { score: Math.round(clamp(score, 0, 100)), reasons, passed: (metrics.ret5 ?? 0) > 0 || (metrics.rvol ?? 0) >= 1 };
}

function scoreAggressiveMomentum(metrics, symbol) {
  const reasons = [];
  let score = 14;
  if (HIGH_BETA.has(symbol)) {
    score += 14;
    reasons.push("Likit ABD yüksek beta / sık işlem momentum adı.");
  }
  if (Number.isFinite(metrics.ret5) && metrics.ret5 > 0) {
    score += clamp(metrics.ret5 * 3.1, 0, 24);
    reasons.push(`Kısa dönem 5 günlük fiyat hareketi güçlü (%${metrics.ret5}).`);
  } else if (Number.isFinite(metrics.ret5)) {
    reasons.push("Kısa dönem ivme henüz pozitif değil.");
  }
  if (Number.isFinite(metrics.rs5) && metrics.rs5 > 0) {
    score += clamp(metrics.rs5 * 2.4, 0, 18);
    reasons.push(`Kısa dönem göreli güç SPY'nin önünde (${metrics.rs5} puan).`);
  } else if (Number.isFinite(metrics.rs5)) {
    reasons.push("Kısa dönem göreli güç henüz SPY'nin önünde değil.");
  }
  if (Number.isFinite(metrics.rvol) && metrics.rvol >= 1.2) {
    score += 12;
    reasons.push(`Hacim artışı sık rotasyonu destekliyor (RVOL ${metrics.rvol}).`);
  } else if (Number.isFinite(metrics.rvol) && metrics.rvol >= 1) {
    score += 6;
    reasons.push(`Göreli hacim ortalama üstünde (RVOL ${metrics.rvol}).`);
  }
  if (metrics.aligned || (Number.isFinite(metrics.sma20) && metrics.price >= metrics.sma20)) {
    score += 8;
    reasons.push("Fiyat kısa ortalama üzerinde; yükselen kısa trend izleniyor.");
  }
  score += liquidityScore(metrics) * 10;
  if (liquidityScore(metrics) >= 0.8) reasons.push("Ortalama hacim yüksek; sık paper giriş-çıkış için likit.");
  return {
    score: Math.round(clamp(score, 0, 100)),
    reasons,
    passed: (metrics.ret5 ?? 0) > 0.4 || (metrics.rs5 ?? 0) > 0.3 || (metrics.rvol ?? 0) >= 1.15
  };
}

function scoreTrendFollowing(metrics) {
  const reasons = [];
  let score = 16;
  const enoughHistory = (metrics.bars || 0) >= 200 && Number.isFinite(metrics.ema50) && Number.isFinite(metrics.ema200);
  if (!enoughHistory) {
    reasons.push("Trend takibi için en az 200 günlük mum gerekir; geçmiş yetersiz.");
    return { score: Math.round(clamp(score, 0, 100)), reasons, passed: false };
  }
  const aligned = metrics.price > metrics.ema50 && metrics.ema50 > metrics.ema200;
  const smaAligned = Number.isFinite(metrics.sma50) && Number.isFinite(metrics.sma200)
    && metrics.price > metrics.sma50 && metrics.sma50 > metrics.sma200;
  if (aligned) {
    score += 28;
    reasons.push("Fiyat EMA50 üzerinde ve EMA50, EMA200 üzerinde; çok haftalık yükseliş trendi duruyor.");
  } else if (smaAligned) {
    score += 16;
    reasons.push("SMA50/SMA200 hizası var; EMA teyidi henüz tam değil.");
  } else {
    reasons.push("EMA50/EMA200 trend hizası yok.");
  }
  const nearHigh = Math.min(metrics.distHigh20 ?? 99, metrics.distHigh50 ?? 99);
  score += proximityScore(nearHigh) * 22;
  if (nearHigh <= 2) reasons.push("Fiyat 20/50 günlük zirveye yakın; trend kırılımı veya devam izleniyor.");
  else if (Number.isFinite(nearHigh)) reasons.push(`20/50 gün zirvesine uzaklık %${nearHigh}.`);
  if (Number.isFinite(metrics.ret50) && metrics.ret50 > 0) {
    score += clamp(metrics.ret50 * 0.35, 0, 14);
    reasons.push(`50 günlük getiri pozitif (%${metrics.ret50}); istikrarlı trend lideri.`);
  } else if (Number.isFinite(metrics.ret20) && metrics.ret20 > 0) {
    score += 6;
    reasons.push(`20 günlük getiri pozitif (%${metrics.ret20}).`);
  }
  if (Number.isFinite(metrics.rvol) && metrics.rvol >= 1) {
    score += clamp((metrics.rvol - 0.8) * 10, 4, 12);
    reasons.push(`Göreli hacim trendi teyit ediyor (RVOL ${metrics.rvol}).`);
  } else if (Number.isFinite(metrics.rvol)) {
    reasons.push(`Göreli hacim henüz teyit vermiyor (RVOL ${metrics.rvol}).`);
  }
  score += liquidityScore(metrics) * 8;
  return {
    score: Math.round(clamp(score, 0, 100)),
    reasons,
    passed: aligned && nearHigh <= 4
  };
}

function scoreDay(metrics, symbol) {
  const reasons = [];
  let score = 24;
  if (DAY_SET.has(symbol)) {
    score += 18;
    reasons.push("Gün içi tarama için ultra likit ABD mega-cap veya endeks ETF'si.");
  } else {
    reasons.push("Portföy veya takip önceliğiyle gün içi havuza alındı.");
  }
  score += liquidityScore(metrics) * 28;
  if (liquidityScore(metrics) >= 0.8) reasons.push("Ortalama hacim yüksek; gün içi spread ve kayma riski daha düşük.");
  if (Number.isFinite(metrics.atrPct) && metrics.atrPct <= 4.5) {
    score += 12;
    reasons.push("Günlük ATR görece sıkı; 5 dakikalık ORB / ortalama dönüş için uygun.");
  } else if (Number.isFinite(metrics.atrPct)) {
    reasons.push(`Günlük ATR %${metrics.atrPct}; gün içi oynaklık izlenmeli.`);
  }
  if (metrics.aligned || metrics.price > metrics.sma20) score += 8;
  return { score: Math.round(clamp(score, 0, 100)), reasons, passed: true };
}

function scoreForMode(mode, metrics, symbol, regime) {
  if (mode === "breakout") return scoreBreakout(metrics);
  if (mode === "sector") return scoreSector(metrics, symbol, regime);
  if (mode === "momentum") return scoreMomentum(metrics, symbol);
  if (mode === "aggressive_momentum") return scoreAggressiveMomentum(metrics, symbol);
  if (mode === "day") return scoreDay(metrics, symbol);
  if (mode === "trend_following") return scoreTrendFollowing(metrics);
  return scoreSwing(metrics);
}

function sourceTagFor(symbol, portfolioSet, watchlistSet) {
  if (portfolioSet.has(symbol)) return "portfolio";
  if (watchlistSet.has(symbol)) return "watchlist";
  return null;
}

function priorityReason(tag) {
  if (tag === "portfolio") return "Portföy önceliği · Atlas portföyündeki ABD sembolü taramanın önüne alındı.";
  if (tag === "watchlist") return "Takip önceliği · Atlas takip listesindeki ABD sembolü taramanın önüne alındı.";
  return null;
}

export function usSymbolsFromPortfolio(snapshot) {
  const positions = Array.isArray(snapshot?.positions) ? snapshot.positions : Array.isArray(snapshot) ? snapshot : [];
  return uniqueUsSymbols(positions);
}

export function usSymbolsFromQuotes(quotes) {
  const list = Array.isArray(quotes?.snapshot?.quotes)
    ? quotes.snapshot.quotes
    : Array.isArray(quotes?.quotes)
      ? quotes.quotes
      : Array.isArray(quotes)
        ? quotes
        : [];
  return uniqueUsSymbols(list);
}

export function buildScanPool({
  mode = "swing",
  portfolioSymbols = [],
  watchlistSymbols = [],
  openPositions = [],
  allowedSymbols = []
} = {}) {
  const allowed = uniqueUsSymbols(allowedSymbols);
  const allowedSet = allowed.length ? new Set(allowed) : null;
  const portfolio = uniqueUsSymbols(portfolioSymbols).filter(symbol => !allowedSet || allowedSet.has(symbol));
  const watchlist = uniqueUsSymbols(watchlistSymbols).filter(symbol => !allowedSet || allowedSet.has(symbol));
  const held = uniqueUsSymbols((openPositions || []).map(item => typeof item === "string" ? item : item?.symbol));
  const base = (allowed.length ? allowed : universeForMode(mode)).filter(symbol => isUsSymbol(symbol));
  const pool = uniqueUsSymbols([...portfolio, ...watchlist, ...held, ...base]);
  return { pool, portfolio, watchlist, held };
}

export function funnelSummaryText({
  broadUniverseCount = 0,
  shortlistCount = 0,
  portfolioPriorityCount = 0,
  mode = "swing"
} = {}) {
  const unit = mode === "sector" ? "ABD ETF'sinden" : "ABD hissesinden";
  const priority = portfolioPriorityCount > 0 ? ` (${portfolioPriorityCount} portföy öncelikli)` : "";
  return `${broadUniverseCount} ${unit} ${shortlistCount} sıcak aday elendi${priority}`;
}

export function screenBroadUniverse({
  mode = "swing",
  histories = {},
  portfolioSymbols = [],
  watchlistSymbols = [],
  openPositions = [],
  allowedSymbols = [],
  regime = "neutral"
} = {}) {
  const { pool, portfolio, watchlist } = buildScanPool({
    mode, portfolioSymbols, watchlistSymbols, openPositions, allowedSymbols
  });
  const portfolioSet = new Set(portfolio);
  const watchlistSet = new Set(watchlist);
  const benchmarkBars = histories.SPY || histories.QQQ || [];
  const scored = [];
  const filteredPriority = [];

  for (const symbol of pool) {
    const metrics = computeScreenMetrics(histories[symbol] || [], benchmarkBars);
    const sourceTag = sourceTagFor(symbol, portfolioSet, watchlistSet);
    if (!metrics.valid) {
      if (sourceTag) {
        filteredPriority.push({
          symbol,
          sourceTag,
          inPortfolio: sourceTag === "portfolio",
          reason: "Yeterli günlük geçmiş yok · öncelikli sembol kısa liste dışında not edildi"
        });
      }
      continue;
    }
    const ranked = scoreForMode(mode, metrics, symbol, regime);
    const reasons = [...ranked.reasons];
    const extra = priorityReason(sourceTag);
    if (extra) reasons.unshift(extra);
    scored.push({
      symbol,
      score: ranked.score,
      reasons,
      neden: reasons[0] || "Mod taramasından geçti.",
      metrics,
      sourceTag,
      inPortfolio: sourceTag === "portfolio",
      passed: ranked.passed,
      priority: sourceTag ? 1 : 0
    });
  }

  scored.sort((a, b) => b.priority - a.priority || b.score - a.score || a.symbol.localeCompare(b.symbol));
  const validPriority = scored.filter(item => item.sourceTag);
  const shortlist = [];
  const seen = new Set();
  for (const item of validPriority) {
    if (shortlist.length >= SHORTLIST_MAX) break;
    shortlist.push(item);
    seen.add(item.symbol);
  }
  const rankedRest = [...scored].sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));
  for (const item of rankedRest) {
    if (shortlist.length >= SHORTLIST_MAX) break;
    if (seen.has(item.symbol)) continue;
    if (shortlist.length >= SHORTLIST_MIN && item.score < 42 && !item.passed) continue;
    shortlist.push(item);
    seen.add(item.symbol);
  }
  if (shortlist.length < SHORTLIST_MIN) {
    for (const item of rankedRest) {
      if (shortlist.length >= SHORTLIST_MIN) break;
      if (seen.has(item.symbol)) continue;
      shortlist.push(item);
      seen.add(item.symbol);
    }
  }

  const usedFallback = scored.length === 0;
  const fallback = usedFallback
    ? uniqueUsSymbols([
      ...portfolio,
      ...watchlist,
      ...fallbackShortlistForMode(mode)
    ]).slice(0, SHORTLIST_MIN).map(symbol => {
      const sourceTag = sourceTagFor(symbol, portfolioSet, watchlistSet);
      const reasons = [
        priorityReason(sourceTag),
        mode === "day"
          ? "Günlük geçmiş henüz yok; likit gün içi yedek listesi kullanıldı."
          : "Günlük geçmiş henüz yok; moda uygun likit yedek liste kullanıldı."
      ].filter(Boolean);
      return {
        symbol,
        score: sourceTag ? 60 : 50,
        reasons,
        neden: reasons[0],
        metrics: {},
        sourceTag,
        inPortfolio: sourceTag === "portfolio",
        passed: true,
        priority: sourceTag ? 1 : 0
      };
    })
    : shortlist;

  const candidates = (usedFallback ? fallback : shortlist).map((item, index) => ({
    ...item,
    rank: index + 1
  }));

  return {
    generatedAt: new Date().toISOString(),
    execution: "paper",
    liveExecution: "locked",
    mode,
    regime,
    broadUniverseCount: pool.length,
    screenedCount: scored.length,
    shortlistCount: candidates.length,
    portfolioPriorityCount: candidates.filter(item => item.inPortfolio).length,
    watchlistPriorityCount: candidates.filter(item => item.sourceTag === "watchlist").length,
    filteredPriority,
    fallback: usedFallback,
    funnelSummary: funnelSummaryText({
      broadUniverseCount: pool.length,
      shortlistCount: candidates.length,
      portfolioPriorityCount: candidates.filter(item => item.inPortfolio).length,
      mode
    }),
    candidates,
    shortlist: candidates.map(item => item.symbol)
  };
}

export function createBroadScreener({
  loadBars = loadDailyBars,
  ttlMs = BROAD_SCREEN_TTL_MS,
  concurrency = BROAD_SCREEN_CONCURRENCY,
  timeoutMs = 3500,
  nowFn = () => Date.now()
} = {}) {
  const cache = new Map();
  let fetchCount = 0;
  let maxInFlight = 0;
  let inFlight = 0;

  async function loadHistories(symbols, localHistories = {}) {
    const histories = {};
    const needed = uniqueUsSymbols(["SPY", "QQQ", ...symbols]);
    await mapPool(needed, concurrency, async symbol => {
      const saved = Array.isArray(localHistories?.[symbol]) ? localHistories[symbol] : localHistories?.[symbol]?.bars;
      if (Array.isArray(saved) && saved.length >= 50) {
        histories[symbol] = saved;
        return;
      }
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      fetchCount += 1;
      try {
        const pending = Promise.resolve(loadBars(symbol, "US"));
        const timeout = new Promise(resolve => setTimeout(() => resolve([]), timeoutMs));
        histories[symbol] = (await Promise.race([pending, timeout])) || [];
      } catch {
        histories[symbol] = [];
      } finally {
        inFlight -= 1;
      }
    });
    return histories;
  }

  function cacheKey({ mode, portfolioSymbols, watchlistSymbols, allowedSymbols, openPositions, volumeClock }) {
    return JSON.stringify({
      mode,
      projected: Boolean(volumeClock),
      portfolio: uniqueUsSymbols(portfolioSymbols),
      watchlist: uniqueUsSymbols(watchlistSymbols),
      allowed: uniqueUsSymbols(allowedSymbols),
      held: uniqueUsSymbols((openPositions || []).map(item => typeof item === "string" ? item : item?.symbol))
    });
  }

  return {
    stats() {
      return { fetchCount, maxInFlight, cacheSize: cache.size };
    },
    resetStats() {
      fetchCount = 0;
      maxInFlight = 0;
    },
    async screen(options = {}) {
      const mode = options.mode || "swing";
      const key = cacheKey(options);
      const now = nowFn();
      const hit = cache.get(key);
      if (hit && hit.expires > now) {
        return { ...hit.value, cached: true };
      }
      const poolInfo = buildScanPool(options);
      const loaded = options.histories && Object.keys(options.histories).length
        ? options.histories
        : await loadHistories(poolInfo.pool, options.localHistories || {});
      const histories = projectSessionVolume(loaded, options.volumeClock);
      const regime = options.regime || classifyMarketRegime({
        benchmarkBars: { SPY: histories.SPY, QQQ: histories.QQQ },
        fallbackBars: histories
      }).regime;
      const value = screenBroadUniverse({ ...options, mode, histories, regime });
      cache.set(key, { expires: now + ttlMs, value });
      return { ...value, cached: false, histories };
    }
  };
}
