const MODE_LABELS = {
  day: "Gün İçi",
  breakout: "Breakout",
  momentum: "Momentum",
  aggressive_momentum: "Agresif Trend & Momentum",
  swing: "Swing",
  trend_following: "Trend",
  sector: "Endeks / ETF",
  monthly_strength: "Aylık Güçlü 3",
  trend_club: "Trend Kulübü"
};

const RULE_LABELS = {
  dataFreshness: "eski veri filtresi",
  killSwitch: "Kill Switch",
  dailyLoss: "günlük zarar limiti",
  maxDrawdown: "azami düşüş limiti",
  maxTradesPerDay: "günlük işlem limiti",
  maxOpenPositions: "açık pozisyon limiti",
  duplicatePosition: "aynı sembol tekrarı",
  allowedSymbol: "izinli sembol listesi",
  maxOrderValue: "emir üst sınırı",
  cash: "nakit kontrolü",
  maxTotalExposure: "toplam maruziyet limiti",
  quantity: "risk bütçesi",
  stopLoss: "stop seviyesi",
  consecutiveLosses: "ardışık zarar freni",
  riskOff: "risk-off rejim filtresi",
  staleFeed: "eski veri filtresi",
  minConvictionScore: "skor eşiği",
  maxConcurrentPositions: "eşzamanlı pozisyon limiti",
  skepticalVeto: "şüpheci veto"
};

function money(value) {
  return Number.isFinite(value) ? `$${value.toFixed(2)}` : "—";
}

function quotePrice(quotes, symbol) {
  const list = Array.isArray(quotes?.snapshot?.quotes) ? quotes.snapshot.quotes
    : Array.isArray(quotes?.quotes) ? quotes.quotes
    : Array.isArray(quotes) ? quotes : [];
  const match = list.find(item => item?.symbol === symbol && Number.isFinite(item.price) && item.price > 0);
  return match ? match.price : null;
}

function laterPrice(symbol, decision, { quotes, ledger, laterPrices }) {
  if (Number.isFinite(laterPrices?.[symbol]) && laterPrices[symbol] > 0) return laterPrices[symbol];
  const live = quotePrice(quotes, symbol);
  if (Number.isFinite(live) && live > 0) return live;
  const position = (ledger?.positions || []).find(item => item.symbol === symbol);
  if (Number.isFinite(position?.lastPrice) && position.lastPrice > 0) return position.lastPrice;
  const trade = (ledger?.trades || []).find(item => item.symbol === symbol && Number.isFinite(item.price) && item.price > 0 && Date.parse(item.at || "") >= Date.parse(decision.time || ""));
  return trade?.price ?? null;
}

function failedRules(entry) {
  return (entry.checks || []).filter(check => check && check.passed === false).map(check => check.name || "unknown");
}

function isVetoedBuy(entry) {
  if (entry.action !== "buy") return false;
  if (Number.isFinite(entry.quantity) && entry.quantity > 0) return false;
  return failedRules(entry).length > 0 || /veto|yok|limit|eski|Kill Switch|izin/i.test(entry.reason || "");
}

function isExecuted(entry) {
  return (entry.action === "buy" || entry.action === "sell") && Number.isFinite(entry.quantity) && entry.quantity > 0;
}

function closedPnls(ledger) {
  return (ledger?.trades || []).filter(trade => trade.side === "sell" || trade.side === "stop");
}

export function reviewDecisions({
  decisions = [],
  ledger = {},
  quotes = null,
  laterPrices = {}
} = {}) {
  const entries = Array.isArray(decisions) ? decisions : [];
  const executed = entries.filter(isExecuted);
  const holds = entries.filter(entry => entry.action === "hold");
  const vetoed = entries.filter(isVetoedBuy);
  const byMode = {};
  const byVetoRule = {};

  for (const entry of entries) {
    const mode = entry.mode || "unknown";
    byMode[mode] ||= { executed: 0, holds: 0, vetoed: 0, realizedPnl: 0, closed: 0 };
    if (isExecuted(entry)) byMode[mode].executed += 1;
    else if (isVetoedBuy(entry)) byMode[mode].vetoed += 1;
    else if (entry.action === "hold") byMode[mode].holds += 1;
  }

  for (const trade of closedPnls(ledger)) {
    const mode = trade.mode || "unknown";
    byMode[mode] ||= { executed: 0, holds: 0, vetoed: 0, realizedPnl: 0, closed: 0 };
    byMode[mode].closed += 1;
    byMode[mode].realizedPnl += Number(trade.realizedPnl) || 0;
  }

  const hypotheticals = [];
  for (const entry of vetoed) {
    for (const rule of failedRules(entry)) {
      byVetoRule[rule] = (byVetoRule[rule] || 0) + 1;
    }
    if (!failedRules(entry).length) byVetoRule.other = (byVetoRule.other || 0) + 1;
    const start = Number(entry.price);
    const later = laterPrice(entry.symbol, entry, { quotes, ledger, laterPrices });
    if (!(start > 0) || !(later > 0) || later === start) {
      hypotheticals.push({
        symbol: entry.symbol,
        mode: entry.mode,
        time: entry.time,
        decisionPrice: start || null,
        laterPrice: later,
        changePct: null,
        outcome: "unknown",
        rules: failedRules(entry),
        reason: entry.reason
      });
      continue;
    }
    const changePct = (later / start - 1) * 100;
    hypotheticals.push({
      symbol: entry.symbol,
      mode: entry.mode,
      time: entry.time,
      decisionPrice: start,
      laterPrice: later,
      changePct: Math.round(changePct * 100) / 100,
      outcome: changePct < 0 ? "avoided_loss" : "missed_gain",
      rules: failedRules(entry),
      reason: entry.reason
    });
  }

  const convictionBlocks = { lowScore: 0, positionCap: 0, filterReject: 0 };
  for (const entry of entries) {
    const reasons = [
      entry.reason,
      ...(entry.riskGate?.vetoReasons || [])
    ].join(" ");
    const failed = failedRules(entry);
    if (failed.includes("minConvictionScore") || /Skor eşiği altında/.test(reasons)) convictionBlocks.lowScore += 1;
    if (failed.includes("maxConcurrentPositions") || /Eşzamanlı pozisyon limiti dolu/.test(reasons)) convictionBlocks.positionCap += 1;
    if (entry.conviction && entry.conviction.passed === false && (entry.action === "hold" || entry.action === "buy")) {
      convictionBlocks.filterReject += 1;
    }
  }

  const avoided = hypotheticals.filter(item => item.outcome === "avoided_loss");
  const missed = hypotheticals.filter(item => item.outcome === "missed_gain");
  const topRule = Object.entries(byVetoRule).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0] || null;
  const modeStats = Object.entries(byMode).map(([mode, stats]) => ({
    mode,
    ...stats,
    expectancy: stats.closed ? stats.realizedPnl / stats.closed : null
  }));
  const rankedModes = modeStats.filter(item => item.closed > 0).sort((a, b) => (b.expectancy ?? -Infinity) - (a.expectancy ?? -Infinity));
  const bestMode = rankedModes[0] || null;
  const worstMode = rankedModes.at(-1) || null;
  const closed = closedPnls(ledger);
  const realized = closed.reduce((sum, trade) => sum + (Number(trade.realizedPnl) || 0), 0);

  const highlights = [];
  highlights.push(`İnceleme: ${executed.length} gerçekleşen paper işlem, ${holds.length} bekleme, ${vetoed.length} risk vetosu.`);
  if (topRule) {
    highlights.push(`Sermayeyi en çok koruyan filtre: ${RULE_LABELS[topRule[0]] || topRule[0]} (${topRule[1]} veto).`);
  } else {
    highlights.push("Bugün kayda geçen bir risk vetosu yok.");
  }
  if (avoided.length || missed.length) {
    highlights.push(`Veto sonrası fiyatı izlenen ${avoided.length + missed.length} sinyalden ${avoided.length} tanesinde zarar önlenmiş, ${missed.length} tanesinde yükseliş kaçmış görünüyor.`);
  } else if (vetoed.length) {
    highlights.push("Veto edilen sinyaller için henüz yeni fiyat yok; varsayımsal sonuç bekleniyor.");
  }
  if (bestMode && worstMode && bestMode.mode !== worstMode.mode) {
    highlights.push(`En yüksek beklenti ${MODE_LABELS[bestMode.mode] || bestMode.mode} modunda (${money(bestMode.expectancy)} / işlem). En düşük beklenti ${MODE_LABELS[worstMode.mode] || worstMode.mode} modunda (${money(worstMode.expectancy)} / işlem).`);
  } else if (bestMode) {
    highlights.push(`${MODE_LABELS[bestMode.mode] || bestMode.mode} modunda kapanan işlem beklentisi ${money(bestMode.expectancy)}.`);
  } else {
    highlights.push("Kapanmış paper işlem olmadığı için mod beklentisi henüz hesaplanamadı.");
  }
  if (convictionBlocks.lowScore || convictionBlocks.positionCap || convictionBlocks.filterReject) {
    highlights.push(`Conviction filtresi: ${convictionBlocks.lowScore} düşük skor, ${convictionBlocks.positionCap} pozisyon limiti, ${convictionBlocks.filterReject} filtre reddi.`);
  } else {
    highlights.push("Conviction filtresi bugün düşük skor veya pozisyon limiti nedeniyle giriş kesmedi.");
  }
  highlights.push(`Kapanan paper işlemlerin toplam sonucu ${money(realized)}. Canlı emir yolu kapalıdır.`);

  return {
    generatedAt: new Date().toISOString(),
    execution: "paper",
    liveExecution: "locked",
    counts: {
      decisions: entries.length,
      executed: executed.length,
      holds: holds.length,
      vetoed: vetoed.length,
      closedTrades: closed.length,
      convictionLowScore: convictionBlocks.lowScore,
      convictionPositionCap: convictionBlocks.positionCap,
      convictionFilterReject: convictionBlocks.filterReject
    },
    convictionBlocks,
    byMode,
    byVetoRule,
    hypotheticals,
    avoidedLosses: avoided.length,
    missedGains: missed.length,
    topProtectiveRule: topRule ? { rule: topRule[0], label: RULE_LABELS[topRule[0]] || topRule[0], count: topRule[1] } : null,
    bestMode: bestMode ? { mode: bestMode.mode, expectancy: bestMode.expectancy } : null,
    worstMode: worstMode ? { mode: worstMode.mode, expectancy: worstMode.expectancy } : null,
    realizedPnl: Math.round(realized * 100) / 100,
    highlights
  };
}
