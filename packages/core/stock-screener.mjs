const MIN_BARS = 50;
const BENCHMARKS = ["SPY", "QQQ"];

const round = (value, digits = 2) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const mean = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

function validBars(bars) {
  return (Array.isArray(bars) ? bars : []).filter(bar =>
    Number.isFinite(bar?.close) && bar.close > 0 &&
    Number.isFinite(bar?.high) && Number.isFinite(bar?.low) && bar.low > 0 && bar.high >= bar.low
  );
}

function sma(closes, length) {
  if (closes.length < length) return null;
  return mean(closes.slice(-length));
}

function trueRanges(bars) {
  const ranges = [];
  for (let i = 1; i < bars.length; i += 1) {
    const bar = bars[i];
    const prev = bars[i - 1].close;
    ranges.push(Math.max(bar.high - bar.low, Math.abs(bar.high - prev), Math.abs(bar.low - prev)));
  }
  return ranges;
}

function atr(bars, length = 14) {
  const ranges = trueRanges(bars);
  if (ranges.length < length) return null;
  return mean(ranges.slice(-length));
}

function windowRange(bars) {
  if (!bars.length) return null;
  return Math.max(...bars.map(bar => bar.high)) - Math.min(...bars.map(bar => bar.low));
}

function periodReturn(bars, days) {
  if (bars.length <= days) return null;
  const latest = bars.at(-1).close;
  const base = bars.at(-1 - days).close;
  return base > 0 ? (latest / base - 1) * 100 : null;
}

function realizedVol(bars, length = 20) {
  if (bars.length <= length) return null;
  const returns = [];
  for (let i = bars.length - length; i < bars.length; i += 1) {
    const prev = bars[i - 1].close;
    if (prev > 0) returns.push(bars[i].close / prev - 1);
  }
  if (returns.length < 5) return null;
  const avg = mean(returns);
  const variance = mean(returns.map(value => (value - avg) ** 2));
  return Math.sqrt(variance) * Math.sqrt(252) * 100;
}

function lastClose(bars, quote) {
  if (Number.isFinite(quote?.price) && quote.price > 0) return quote.price;
  return bars.at(-1)?.close ?? null;
}

export function classifyMarketRegime({ benchmarkBars = {}, fallbackBars = {} } = {}) {
  const preferred = BENCHMARKS.map(symbol => ({ symbol, bars: validBars(benchmarkBars[symbol]) })).find(item => item.bars.length >= 50);
  const fallbackPool = Object.entries(fallbackBars || {})
    .map(([symbol, bars]) => ({ symbol, bars: validBars(bars) }))
    .filter(item => item.bars.length >= 50)
    .sort((a, b) => b.bars.length - a.bars.length || a.symbol.localeCompare(b.symbol));
  const source = preferred || fallbackPool[0] || null;
  if (!source) {
    return {
      regime: "neutral",
      benchmark: null,
      explanation: "Piyasa rejimi için yeterli endeks geçmişi yok. Varsayılan olarak nötr kabul edildi.",
      metrics: { trend: null, volatility: null, return20d: null }
    };
  }

  const bars = source.bars;
  const closes = bars.map(bar => bar.close);
  const price = closes.at(-1);
  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  const ret20 = periodReturn(bars, 20);
  const vol = realizedVol(bars, 20);
  const trendUp = Number.isFinite(sma20) && Number.isFinite(sma50) && price > sma20 && sma20 > sma50;
  const trendDown = Number.isFinite(sma20) && Number.isFinite(sma50) && price < sma20 && sma20 < sma50;
  const highVol = Number.isFinite(vol) && vol >= 28;
  const weakReturn = Number.isFinite(ret20) && ret20 <= -4;
  const strongReturn = Number.isFinite(ret20) && ret20 >= 2;

  let regime = "neutral";
  if (trendUp && !highVol && (strongReturn || (Number.isFinite(ret20) && ret20 >= 0))) regime = "risk_on";
  else if (trendDown || (highVol && weakReturn) || (weakReturn && price < sma50)) regime = "risk_off";

  const label = source.symbol;
  const explanation = regime === "risk_on"
    ? `${label} kısa ve orta vadeli ortalamaların üzerinde. Piyasa risk iştahı açık görünüyor; yine de paper limitleri geçerli.`
    : regime === "risk_off"
      ? `${label} ortalamaların altında veya oynaklık yüksek. Piyasa riskten kaçınıyor; yeni paper girişleri isteğe bağlı durdurulabilir.`
      : `${label} net bir yön göstermiyor. Piyasa nötr; adaylar izlenebilir ama teyit beklenmeli.`;

  return {
    regime,
    benchmark: label,
    explanation,
    metrics: {
      trend: trendUp ? "up" : trendDown ? "down" : "mixed",
      volatility: round(vol, 2),
      return20d: round(ret20, 2),
      sma20: round(sma20, 2),
      sma50: round(sma50, 2),
      price: round(price, 2)
    }
  };
}

function tightnessMetric(bars) {
  if (bars.length < 30) return { value: null, score: 0, warning: "Sıkılık için yeterli mum yok" };
  const recent = bars.slice(-10);
  const prior = bars.slice(-30, -10);
  const recentRange = windowRange(recent);
  const priorRange = windowRange(prior);
  const recentAtr = atr(recent, Math.min(9, recent.length - 1));
  const priorAtr = atr(prior, Math.min(14, prior.length - 1));
  if (!(recentRange > 0) || !(priorRange > 0)) return { value: null, score: 0, warning: "Sıkılık hesaplanamadı" };
  const rangeRatio = recentRange / priorRange;
  const atrRatio = recentAtr > 0 && priorAtr > 0 ? recentAtr / priorAtr : rangeRatio;
  const contraction = (rangeRatio + atrRatio) / 2;
  const score = clamp((1.15 - contraction) / 0.7, 0, 1);
  return { value: round(contraction, 3), score, warning: null };
}

function relativeStrengthMetric(bars, benchmarkBars) {
  const stockRet = periodReturn(bars, 20);
  const bench = validBars(benchmarkBars);
  const benchRet = bench.length > 20 ? periodReturn(bench, 20) : 0;
  if (!Number.isFinite(stockRet)) return { value: null, score: 0, warning: "Göreli güç için yeterli geçmiş yok" };
  const rs = stockRet - (Number.isFinite(benchRet) ? benchRet : 0);
  const score = clamp((rs + 8) / 20, 0, 1);
  return { value: round(rs, 2), score, warning: bench.length > 20 ? null : "Karşılaştırma endeksi yok · mutlak getiri kullanıldı" };
}

function rvolMetric(bars) {
  const volumes = bars.map(bar => bar.volume).filter(value => Number.isFinite(value) && value >= 0);
  if (volumes.length < 21) return { value: null, score: 0.45, warning: "Hacim serisi yok · RVOL atlandı" };
  const last = volumes.at(-1);
  const avg = mean(volumes.slice(-21, -1));
  if (!(avg > 0)) return { value: null, score: 0.45, warning: "Ortalama hacim yok · RVOL atlandı" };
  const rvol = last / avg;
  const score = clamp((rvol - 0.7) / 1.3, 0, 1);
  return { value: round(rvol, 2), score, warning: null };
}

function breakoutMetric(bars, price) {
  if (bars.length < 20 || !(price > 0)) return { value: null, score: 0, warning: "Kırılım seviyesi için yeterli geçmiş yok", high20: null, high50: null };
  const high20 = Math.max(...bars.slice(-20).map(bar => bar.high));
  const high50 = bars.length >= 50 ? Math.max(...bars.slice(-50).map(bar => bar.high)) : high20;
  const level = Math.max(high20, high50);
  const distancePct = (level - price) / price * 100;
  let score = 0;
  if (distancePct <= 0) score = 0.72;
  else if (distancePct <= 1.5) score = 1;
  else if (distancePct <= 3) score = 0.82;
  else if (distancePct <= 6) score = 0.5;
  else score = clamp(1 - distancePct / 20, 0, 0.4);
  return { value: round(distancePct, 2), score, warning: null, high20: round(high20, 2), high50: round(high50, 2) };
}

function trendMetric(bars, price) {
  const closes = bars.map(bar => bar.close);
  const sma20 = sma(closes, 20);
  const sma50 = sma(closes, 50);
  if (!Number.isFinite(sma20) || !Number.isFinite(sma50) || !(price > 0)) {
    return { aligned: false, score: 0, warning: "SMA20/SMA50 için yeterli geçmiş yok", sma20, sma50 };
  }
  const aligned = price > sma20 && sma20 > sma50;
  return { aligned, score: aligned ? 1 : price > sma50 ? 0.45 : 0.1, warning: null, sma20: round(sma20, 2), sma50: round(sma50, 2) };
}

function stageFor({ score, breakoutDistancePct, trendAligned, insufficient }) {
  if (insufficient) return "insufficient";
  if (Number.isFinite(breakoutDistancePct) && breakoutDistancePct < -1.5) return "extended";
  if (score >= 72 && trendAligned && Number.isFinite(breakoutDistancePct) && breakoutDistancePct <= 2) return "ready";
  if (score >= 55 && trendAligned) return "setup";
  return "watch";
}

export function scoreCandidate({
  symbol,
  market = "US",
  bars = [],
  benchmarkBars = [],
  quote = null,
  regime = "neutral",
  dataFresh = false
} = {}) {
  const reasons = [];
  const warnings = [];
  const series = validBars(bars);
  const price = lastClose(series, quote);
  const insufficient = series.length < MIN_BARS || !(price > 0);
  if (insufficient) warnings.push("Yetersiz geçmiş · aday puanı sınırlı");
  if (!dataFresh) warnings.push("Atlas kotasyonu taze değil · araştırma yine de yerel geçmişle yapıldı");

  const tightness = tightnessMetric(series);
  const relativeStrength = relativeStrengthMetric(series, benchmarkBars);
  const rvol = rvolMetric(series);
  const breakout = breakoutMetric(series, price);
  const trend = trendMetric(series, price);
  for (const item of [tightness, relativeStrength, rvol, breakout, trend]) {
    if (item.warning) warnings.push(item.warning);
  }

  const weights = rvol.value == null
    ? { tightness: 28, relativeStrength: 27, rvol: 0, breakout: 25, trend: 20 }
    : { tightness: 24, relativeStrength: 24, rvol: 16, breakout: 20, trend: 16 };
  const raw = (
    tightness.score * weights.tightness +
    relativeStrength.score * weights.relativeStrength +
    rvol.score * weights.rvol +
    breakout.score * weights.breakout +
    trend.score * weights.trend
  );
  let score = insufficient ? Math.min(35, Math.round(raw * 0.45)) : Math.round(clamp(raw, 0, 100));
  if (regime === "risk_off") score = Math.max(0, score - 8);
  if (regime === "risk_on" && trend.aligned) score = Math.min(100, score + 3);

  if (tightness.value != null && tightness.value <= 0.75) reasons.push("Son günlerde fiyat aralığı daraldı; kırılım öncesi sıkışma izleniyor.");
  else if (tightness.value != null) reasons.push("Fiyat aralığı henüz yeterince sıkı değil.");
  if (relativeStrength.value != null && relativeStrength.value > 0) reasons.push(`Endekse göre göreli güç pozitif (${relativeStrength.value} puan).`);
  else if (relativeStrength.value != null) reasons.push("Göreli güç endeksin gerisinde.");
  if (rvol.value != null && rvol.value >= 1.2) reasons.push(`Göreli hacim yüksek (RVOL ${rvol.value}).`);
  else if (rvol.value != null) reasons.push(`Göreli hacim ortalama civarında (RVOL ${rvol.value}).`);
  if (breakout.value != null && breakout.value <= 2) reasons.push("Fiyat 20/50 günlük zirveye yakın; kırılım mesafesi kısa.");
  else if (breakout.value != null) reasons.push(`Kırılım seviyesine uzaklık %${breakout.value}.`);
  if (trend.aligned) reasons.push("Fiyat SMA20 üzerinde ve SMA20, SMA50 üzerinde.");
  else reasons.push("SMA20/SMA50 trend hizası henüz yok.");
  if (regime === "risk_off") warnings.push("Piyasa rejimi risk-off · aday puanı temkinli düşürüldü");

  return {
    symbol,
    market,
    score,
    regime,
    stage: stageFor({
      score,
      breakoutDistancePct: breakout.value,
      trendAligned: trend.aligned,
      insufficient
    }),
    metrics: {
      tightness: tightness.value,
      relativeStrength: relativeStrength.value,
      rvol: rvol.value,
      breakoutDistancePct: breakout.value,
      trendAligned: Boolean(trend.aligned),
      price: round(price, 4),
      sma20: trend.sma20 ?? null,
      sma50: trend.sma50 ?? null,
      high20: breakout.high20,
      high50: breakout.high50
    },
    reasons,
    warnings,
    dataFresh: Boolean(dataFresh)
  };
}

export function screenCandidates({
  symbols = [],
  histories = {},
  quotes = [],
  dataFresh = false,
  markets = {}
} = {}) {
  const quoteList = Array.isArray(quotes) ? quotes : [];
  const quoteMap = new Map(quoteList.map(item => [item.symbol, item]));
  const benchmarkBars = {};
  for (const symbol of BENCHMARKS) {
    if (histories[symbol]) benchmarkBars[symbol] = histories[symbol];
  }
  const regime = classifyMarketRegime({ benchmarkBars, fallbackBars: histories });
  const benchmarkSeries = validBars(benchmarkBars[regime.benchmark] || histories[regime.benchmark] || []);
  const unique = [];
  for (const item of symbols) {
    const symbol = String(item || "").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol) || unique.includes(symbol)) continue;
    unique.push(symbol);
  }

  const candidates = unique.map(symbol => scoreCandidate({
    symbol,
    market: markets[symbol] || quoteMap.get(symbol)?.market || "US",
    bars: histories[symbol] || [],
    benchmarkBars: benchmarkSeries,
    quote: quoteMap.get(symbol) || null,
    regime: regime.regime,
    dataFresh
  })).sort((a, b) => b.score - a.score || a.symbol.localeCompare(b.symbol));

  return {
    generatedAt: new Date().toISOString(),
    execution: "paper",
    liveExecution: "locked",
    regime: regime.regime,
    regimeDetail: regime,
    candidates
  };
}

export function barsFromQuoteSamples(samples = []) {
  return (Array.isArray(samples) ? samples : []).flatMap(sample => {
    const close = Number(sample?.price ?? sample?.close);
    if (!Number.isFinite(close) || close <= 0) return [];
    const high = Number.isFinite(sample.high) ? sample.high : close;
    const low = Number.isFinite(sample.low) ? sample.low : close;
    return [{
      time: Date.parse(sample.at || sample.time) || Date.now(),
      open: Number.isFinite(sample.open) ? sample.open : close,
      high: Math.max(high, close),
      low: Math.min(low, close),
      close,
      volume: Number.isFinite(sample.volume) ? sample.volume : null
    }];
  });
}
