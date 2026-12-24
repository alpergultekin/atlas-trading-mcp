// Confirms live fills from the visible Atlas portfolio. It only ever answers "filled":
// a missing or unclear change leaves the order for a later snapshot or the user.
export const FILL_QUANTITY_TOLERANCE = 0.03;

function usdPositions(portfolio) {
  const positions = portfolio?.snapshot?.positions;
  if (!portfolio?.connected || portfolio.stale || !Array.isArray(positions)) return null;
  return positions.filter(position => position.currency !== "TRY");
}

export function portfolioBaseline(portfolio, symbol) {
  const positions = usdPositions(portfolio);
  if (!positions) return null;
  const position = positions.find(item => item.symbol === symbol);
  return {
    quantity: position ? position.quantity : 0,
    count: positions.length,
    capturedAt: portfolio.snapshot.capturedAt
  };
}

export function filledQuantity(order, portfolio) {
  const positions = usdPositions(portfolio);
  if (!positions || !order?.baseline || order.status !== "submitted") return null;
  // The snapshot must be newer than the submit report, otherwise it cannot show this order.
  if (!(Date.parse(portfolio.snapshot.capturedAt) > Date.parse(order.completedAt))) return null;
  const expected = order.quantity > 0 ? order.quantity : order.notionalUsd / order.expectedPrice;
  if (!(expected > 0)) return null;
  const position = positions.find(item => item.symbol === order.symbol);
  // A row can be absent only because the table is virtualized. Treat it as sold out
  // only when exactly that one row is gone.
  if (!position && !(order.side === "sell" && order.baseline.count - 1 === positions.length)) return null;
  const after = position ? position.quantity : 0;
  const change = order.side === "sell" ? order.baseline.quantity - after : after - order.baseline.quantity;
  return Math.abs(change - expected) <= expected * FILL_QUANTITY_TOLERANCE ? change : null;
}

const MONTHS = ["ocak", "şubat", "mart", "nisan", "mayıs", "haziran", "temmuz", "ağustos", "eylül", "ekim", "kasım", "aralık"];
// "24 Aralık 15:03 tarihinde $40.04 fiyattan verdiğin SOXL limit alış emrin gerçekleşti."
const FILL_MESSAGE = /(\d{1,2}) (\p{L}+) (\d{1,2}):(\d{2}) tarihinde \$([\d.,]+) fiyattan verdiğin ([A-Z][A-Z0-9.-]*) limit (alış|satış) emrin gerçekleşti/u;

function messagePrice(value) {
  const decimal = value.match(/[.,](\d{1,2})$/);
  const whole = (decimal ? value.slice(0, decimal.index) : value).replace(/[.,]/g, "");
  return Number(decimal ? `${whole}.${decimal[1]}` : whole);
}

// The time in the message is when the order was placed, so it must match this submit.
export function notificationConfirmsFill(order, texts) {
  if (order?.status !== "submitted" || !order.limitPrice) return false;
  const from = Date.parse(order.claimedAt) - 60_000;
  const until = Date.parse(order.completedAt) + 60_000;
  if (!Number.isFinite(from) || !Number.isFinite(until)) return false;
  return (Array.isArray(texts) ? texts : []).some(text => {
    const match = String(text).match(FILL_MESSAGE);
    if (!match) return false;
    const [, day, monthName, hour, minute, price, symbol, side] = match;
    const month = MONTHS.indexOf(monthName.toLocaleLowerCase("tr-TR"));
    if (month < 0 || symbol !== order.symbol || (side === "satış") !== (order.side === "sell")) return false;
    const placed = new Date(new Date(order.claimedAt).getFullYear(), month, Number(day), Number(hour), Number(minute)).getTime();
    return placed >= from && placed <= until && Math.abs(messagePrice(price) - order.limitPrice) < 0.005;
  });
}
