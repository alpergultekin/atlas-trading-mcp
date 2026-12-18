export function evaluatePaperOrder({ side, quantity, price, cash, maxOrderValue, dailyLoss, maxDailyLoss }) {
  const errors = [];
  if (!(["buy", "sell"].includes(side))) errors.push("Unsupported side");
  for (const [name, value] of Object.entries({ quantity, price, cash, maxOrderValue, dailyLoss, maxDailyLoss })) {
    if (typeof value !== "number" || !Number.isFinite(value)) errors.push(`${name} must be finite`);
  }
  if (errors.length) return { allowed: false, errors };
  if (quantity <= 0 || price <= 0) errors.push("Quantity and price must be positive");
  const orderValue = quantity * price;
  if (orderValue > maxOrderValue) errors.push("Paper order exceeds configured position limit");
  if (side === "buy" && orderValue > cash) errors.push("Insufficient paper cash");
  if (dailyLoss >= maxDailyLoss) errors.push("Daily paper loss limit reached");
  return { allowed: errors.length === 0, orderValue, errors };
}
