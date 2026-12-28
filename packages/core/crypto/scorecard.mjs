// What each mode has really done on paper, apart from the historical test printed next to it.
import { ledgerEdgeStats } from "../quant-math.mjs";
import { CRYPTO_MODES } from "./modes.mjs";

const DAY = 86_400_000;
export const FORWARD_TEST = Object.freeze({ trades: 20, days: 90, profitFactor: 1.1 });

/** One row per mode. A sale counts for the mode that bought the coin, even if the bot has changed mode since. */
export function cryptoScorecard(ledger, now) {
  const found = new Map(CRYPTO_MODES.map(mode => [mode.id, { firstAt: null, sales: [] }]));
  const boughtBy = new Map();
  for (const trade of [...(ledger?.trades || [])].reverse()) {
    if (trade.side === "buy") {
      boughtBy.set(trade.symbol, trade.mode);
      const row = found.get(trade.mode);
      if (row) row.firstAt ??= trade.at;
    } else found.get(boughtBy.get(trade.symbol) ?? trade.mode)?.sales.push(trade);
  }
  return CRYPTO_MODES.map(({ id, label }) => {
    const { firstAt, sales } = found.get(id);
    const { tradeCount, profitFactor } = ledgerEdgeStats({ trades: sales });
    let streak = 0, losingStreak = 0;
    for (const { realizedPnl } of sales) {
      streak = realizedPnl < 0 ? streak + 1 : 0;
      losingStreak = Math.max(losingStreak, streak);
    }
    const days = firstAt ? Math.max(0, Math.floor((now - Date.parse(firstAt)) / DAY)) : 0;
    // No losing trade yet leaves the profit factor without a value, which is a pass only if something was won.
    const passed = profitFactor == null ? tradeCount > 0 : profitFactor >= FORWARD_TEST.profitFactor;
    return { id, label, trades: tradeCount, tradeDays: new Set(sales.map(sale => sale.at.slice(0, 10))).size, days, profitFactor, losingStreak,
      verdict: tradeCount < FORWARD_TEST.trades || days < FORWARD_TEST.days ? "waiting" : passed ? "passed" : "failed" };
  });
}
