export const TRADING_MODES = Object.freeze({
  analysis: "analysis",
  paper: "paper",
  assisted: "assisted",
  live: "live"
});

export const DEFAULT_RISK_SETTINGS = Object.freeze({
  capital: 100,
  maxOrderValue: 100,
  maxDailyLossPercent: 3,
  stopLossPercent: 3
});

export function normalizeRiskSettings(value = {}) {
  const settings = {
    capital: Number(value.capital ?? DEFAULT_RISK_SETTINGS.capital),
    maxOrderValue: Number(value.maxOrderValue ?? DEFAULT_RISK_SETTINGS.maxOrderValue),
    maxDailyLossPercent: Number(value.maxDailyLossPercent ?? DEFAULT_RISK_SETTINGS.maxDailyLossPercent),
    stopLossPercent: Number(value.stopLossPercent ?? DEFAULT_RISK_SETTINGS.stopLossPercent)
  };
  if (!Number.isFinite(settings.capital) || settings.capital <= 0 || settings.capital > Number.MAX_SAFE_INTEGER) throw new Error("Capital must be a positive USD amount");
  if (!Number.isFinite(settings.maxOrderValue) || settings.maxOrderValue <= 0 || settings.maxOrderValue > settings.capital) throw new Error("Order limit must be positive and no greater than the capital limit");
  if (!Number.isFinite(settings.maxDailyLossPercent) || settings.maxDailyLossPercent <= 0 || settings.maxDailyLossPercent > 100) throw new Error("Daily loss limit must be between 0 and 100 percent");
  if (!Number.isFinite(settings.stopLossPercent) || settings.stopLossPercent <= 0 || settings.stopLossPercent > 100) throw new Error("Stop-loss must be between 0 and 100 percent");
  return settings;
}

export function createPaperAccount(settings = DEFAULT_RISK_SETTINGS, saved = {}) {
  const risk = normalizeRiskSettings(settings);
  const positions = Array.isArray(saved.positions) ? saved.positions.filter(position =>
    typeof position.symbol === "string" && Number.isFinite(position.quantity) && position.quantity > 0 &&
    Number.isFinite(position.averageEntry) && position.averageEntry > 0
  ) : [];
  const trades = Array.isArray(saved.trades) ? saved.trades.slice(0, 100).filter(trade =>
    typeof trade.symbol === "string" && ["buy", "sell", "stop"].includes(trade.side) && Number.isFinite(trade.quantity) && Number.isFinite(trade.price)
  ) : [];
  const savedCash = Number(saved.cash ?? risk.capital);
  return { cash: Math.max(0, Math.min(risk.capital, Number.isFinite(savedCash) ? savedCash : risk.capital)), positions, trades };
}

export function evaluatePaperOrder({ side, symbol, quantity, price, account, settings = DEFAULT_RISK_SETTINGS, dailyLoss = 0 }) {
  const errors = [];
  let risk;
  try { risk = normalizeRiskSettings(settings); } catch (error) { return { allowed: false, errors: [error.message] }; }
  if (!["buy", "sell"].includes(side)) errors.push("Unsupported side");
  if (typeof symbol !== "string" || !/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol)) errors.push("Invalid symbol");
  if (!Number.isFinite(quantity) || quantity <= 0) errors.push("Quantity must be positive");
  if (!Number.isFinite(price) || price <= 0) errors.push("Price must be positive");
  if (!Number.isFinite(dailyLoss) || dailyLoss < 0) errors.push("Daily loss must be non-negative");
  if (errors.length) return { allowed: false, errors };
  const orderValue = Math.round(quantity * price * 100) / 100;
  const dailyLossLimit = Math.round(risk.capital * risk.maxDailyLossPercent) / 100;
  if (orderValue > risk.maxOrderValue) errors.push("Paper order exceeds configured USD order limit");
  if (dailyLoss >= dailyLossLimit) errors.push("Paper daily loss limit reached");
  if (side === "buy" && orderValue > account.cash) errors.push("Insufficient paper cash");
  const position = account.positions.find(item => item.symbol === symbol);
  if (side === "sell" && (!position || quantity > position.quantity + 1e-8)) errors.push("Sell quantity exceeds paper position");
  return { allowed: errors.length === 0, orderValue, dailyLossLimit, errors };
}

export function applyPaperOrder({ side, symbol, quantity, price, account, settings = DEFAULT_RISK_SETTINGS }) {
  const next = structuredClone(account);
  const value = Math.round(quantity * price * 100) / 100;
  const existing = next.positions.find(item => item.symbol === symbol);
  const realizedPnl = side === "sell" && existing ? Math.round((price - existing.averageEntry) * quantity * 100) / 100 : 0;
  if (side === "buy") {
    const position = next.positions.find(item => item.symbol === symbol);
    if (position) {
      const total = position.quantity + quantity;
      position.averageEntry = ((position.quantity * position.averageEntry) + value) / total;
      position.quantity = total;
    } else next.positions.push({ symbol, quantity, averageEntry: price });
    next.cash = Math.round((next.cash - value) * 100) / 100;
  } else {
    const position = next.positions.find(item => item.symbol === symbol);
    position.quantity = Math.round((position.quantity - quantity) * 1e8) / 1e8;
    next.cash = Math.round((next.cash + value) * 100) / 100;
    if (position.quantity <= 1e-8) next.positions = next.positions.filter(item => item.symbol !== symbol);
  }
  next.trades.unshift({ side, symbol, quantity, price, value, realizedPnl, at: new Date().toISOString(), mode: "paper" });
  next.trades = next.trades.slice(0, 100);
  return next;
}

export function triggerPaperStops({ account, quotes, settings = DEFAULT_RISK_SETTINGS }) {
  const next = structuredClone(account);
  const stopRate = normalizeRiskSettings(settings).stopLossPercent / 100;
  const triggered = [];
  for (const position of [...next.positions]) {
    const quote = quotes?.find(item => item.symbol === position.symbol && item.currency === "USD" && Number.isFinite(item.price) && item.price > 0);
    if (!quote || quote.price > position.averageEntry * (1 - stopRate)) continue;
    const quantity = position.quantity;
    const value = Math.round(quantity * quote.price * 100) / 100;
    next.cash = Math.round((next.cash + value) * 100) / 100;
    next.positions = next.positions.filter(item => item.symbol !== position.symbol);
    const realizedPnl = Math.round((quote.price - position.averageEntry) * quantity * 100) / 100;
    const trade = { side: "stop", symbol: position.symbol, quantity, price: quote.price, value, realizedPnl, at: new Date().toISOString(), mode: "paper", reason: `${normalizeRiskSettings(settings).stopLossPercent}% paper stop-loss` };
    next.trades.unshift(trade);
    triggered.push(trade);
  }
  next.trades = next.trades.slice(0, 100);
  return { account: next, triggered };
}

export function executeCouncilPaperOrder({ result, mode, price, account, settings, dailyLoss }) {
  if (mode !== "paper" || result.status !== "consensus" || !["BUY", "SELL"].includes(result.action)) {
    return { account, executed: false, errors: [] };
  }
  const order = { side: result.action.toLowerCase(), symbol: result.symbol, quantity: 1, price, account, settings, dailyLoss };
  const evaluated = evaluatePaperOrder(order);
  if (!evaluated.allowed) return { account, executed: false, errors: evaluated.errors };
  return { account: applyPaperOrder(order), executed: true, errors: [] };
}
