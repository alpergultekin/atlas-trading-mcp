const MIN_HISTORY_TRADES = 8;
const CAUTIOUS_WIN_RATE = 0.5;
const DEFAULT_REWARD_RISK = 1.5;
const KELLY_FRACTION = 0.25;
const WEAK_EDGE_RISK_SCALE = 0.25;

const round = (value, digits = 4) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const QUANT_MATH_DEFAULTS = Object.freeze({
  minHistoryTrades: MIN_HISTORY_TRADES,
  cautiousWinRate: CAUTIOUS_WIN_RATE,
  defaultRewardRisk: DEFAULT_REWARD_RISK,
  kellyFraction: KELLY_FRACTION,
  minRewardRisk: DEFAULT_REWARD_RISK
});

export function riskRewardRatio({ price, stop, target } = {}) {
  if (!(price > 0) || !(stop > 0) || !(target > 0) || !(stop < price) || !(target > price)) return null;
  const risk = price - stop;
  const reward = target - price;
  if (!(risk > 0) || !(reward > 0)) return null;
  return round(reward / risk, 4);
}

export function breakEvenWinRate(rewardRisk) {
  if (!(rewardRisk > 0)) return null;
  return round(1 / (1 + rewardRisk), 4);
}

export function closedTradePnls(ledger) {
  return (Array.isArray(ledger?.trades) ? ledger.trades : [])
    .filter(trade => (trade?.side === "sell" || trade?.side === "stop") && Number.isFinite(Number(trade.realizedPnl)))
    .map(trade => Number(trade.realizedPnl));
}

export function ledgerEdgeStats(ledger) {
  const pnls = closedTradePnls(ledger);
  const wins = pnls.filter(value => value > 0);
  const losses = pnls.filter(value => value < 0);
  const tradeCount = pnls.length;
  const winRate = tradeCount ? wins.length / tradeCount : null;
  const avgWin = wins.length ? wins.reduce((sum, value) => sum + value, 0) / wins.length : 0;
  const avgLoss = losses.length ? Math.abs(losses.reduce((sum, value) => sum + value, 0) / losses.length) : 0;
  const grossWin = wins.reduce((sum, value) => sum + value, 0);
  const grossLoss = Math.abs(losses.reduce((sum, value) => sum + value, 0));
  const expectancy = tradeCount
    ? (winRate * avgWin) - ((1 - winRate) * avgLoss)
    : null;
  const profitFactor = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? null : 0);
  const payoff = avgLoss > 0 ? avgWin / avgLoss : (avgWin > 0 ? null : 0);
  return {
    tradeCount,
    wins: wins.length,
    losses: losses.length,
    winRate: round(winRate, 4),
    avgWin: round(avgWin, 4),
    avgLoss: round(avgLoss, 4),
    expectancy: round(expectancy, 4),
    profitFactor: profitFactor == null ? null : round(profitFactor, 4),
    payoff: payoff == null ? null : round(payoff, 4)
  };
}

export function fullKellyFraction({ winRate, rewardRisk } = {}) {
  if (!Number.isFinite(winRate) || !(rewardRisk > 0)) return 0;
  const p = clamp(winRate, 0, 1);
  const fraction = p - ((1 - p) / rewardRisk);
  return round(fraction, 6);
}

export function fractionalKelly({ winRate, rewardRisk, fraction = KELLY_FRACTION } = {}) {
  const full = fullKellyFraction({ winRate, rewardRisk });
  const sized = Math.max(0, full) * (Number.isFinite(fraction) ? fraction : KELLY_FRACTION);
  return round(sized, 6);
}

export function estimateEdge({ ledger, price, stop, target, rewardRisk } = {}) {
  const stats = ledgerEdgeStats(ledger);
  const computedR = Number.isFinite(rewardRisk) ? rewardRisk : riskRewardRatio({ price, stop, target });
  const usedR = computedR > 0 ? computedR : DEFAULT_REWARD_RISK;
  const enoughHistory = stats.tradeCount >= MIN_HISTORY_TRADES && Number.isFinite(stats.winRate);
  const winRate = enoughHistory ? stats.winRate : CAUTIOUS_WIN_RATE;
  const payoff = enoughHistory && stats.payoff > 0 ? stats.payoff : usedR;
  const expectancy = enoughHistory && Number.isFinite(stats.expectancy)
    ? stats.expectancy
    : round((winRate * usedR) - (1 - winRate), 4);
  const quarterKelly = fractionalKelly({ winRate, rewardRisk: payoff });
  return {
    rewardRisk: round(usedR, 4),
    observedRewardRisk: computedR,
    breakEvenWinRate: breakEvenWinRate(usedR),
    winRate: round(winRate, 4),
    expectancy: round(expectancy, 4),
    quarterKelly,
    quarterKellyPct: round(quarterKelly * 100, 4),
    sampleSize: stats.tradeCount,
    source: enoughHistory ? "paper-ledger" : "cautious-prior",
    educational: !enoughHistory,
    label: enoughHistory
      ? `Paper geçmişi (${stats.tradeCount} kapanış)`
      : `Eğitim amaçlı temkinli öncül · ${stats.tradeCount} kapanış < ${MIN_HISTORY_TRADES}`
  };
}

export function planBuySize({ price, stop, target, ledger, policy } = {}) {
  const userRiskPct = Number.isFinite(policy?.riskPerTradePct) ? policy.riskPerTradePct : 1;
  const edge = estimateEdge({ ledger, price, stop, target });
  let appliedRiskPct = userRiskPct;
  let tightened = false;
  if (edge.quarterKellyPct > 0) {
    appliedRiskPct = Math.min(userRiskPct, edge.quarterKellyPct);
    tightened = appliedRiskPct + 1e-9 < userRiskPct;
  } else {
    appliedRiskPct = Math.min(userRiskPct, userRiskPct * WEAK_EDGE_RISK_SCALE);
    tightened = true;
  }
  appliedRiskPct = Math.max(0, Math.min(userRiskPct, appliedRiskPct));
  const rewardText = Number.isFinite(edge.observedRewardRisk) ? `R=${edge.observedRewardRisk.toFixed(2)}` : "R=öncül 1.50";
  const breakEvenPct = Number.isFinite(edge.breakEvenWinRate) ? `%${(edge.breakEvenWinRate * 100).toFixed(0)}` : "—";
  const rationale = tightened
    ? `Boyut: ${rewardText} · başabaş ${breakEvenPct} · çeyrek-Kelly kullanıcı %${userRiskPct} limitini %${appliedRiskPct.toFixed(2)} seviyesine sıkılaştırdı · ${edge.label}`
    : `Boyut: ${rewardText} · başabaş ${breakEvenPct} · çeyrek-Kelly tavanı kullanıcı %${userRiskPct} işlem riskinde kaldı · ${edge.label}`;
  return {
    ...edge,
    userRiskPct,
    appliedRiskPct: round(appliedRiskPct, 4),
    tightened,
    rationale
  };
}

export function summarizeClosedTrades(ledger) {
  const stats = ledgerEdgeStats(ledger);
  return {
    tradeCount: stats.tradeCount,
    winRate: stats.winRate,
    expectancy: stats.expectancy,
    profitFactor: stats.profitFactor
  };
}
