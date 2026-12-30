// Backtest of the written Trend Kulübü breakout rules on daily prices.
// data = { SYMBOL: [[dayNumber, open, high, low, close, volume], ...] }, split and dividend adjusted.
// Rules were fixed before the first run; the variants only switch one rule at a time.
// Usage: node research/trend_club_test.mjs prices.json
export function runTrendClub(data, options = {}) {
  const o = {
    base: 20, maxDepth: 0.15, volume: 1.2, chase: 1.05, minRR: 2, regime: true, regimeExit: true,
    strength: true, exit: "target", entry: "open", slip: 0.0005, minPrice: 5, minDollar: 5e6,
    ...options
  };
  const sma = (rows, i, n) => {
    if (i + 1 < n) return null;
    let total = 0;
    for (let k = i - n + 1; k <= i; k += 1) total += rows[k][4];
    return total / n;
  };
  const market = data.QQQ;
  const marketIndex = new Map(market.map((row, i) => [row[0], i]));
  const marketAverage = market.map((_, i) => sma(market, i, 50));
  const trades = [];
  for (const symbol of o.symbols || Object.keys(data)) {
    const rows = data[symbol];
    let i = 200;
    while (rows && i < rows.length - 1) {
      const row = rows[i];
      const mi = marketIndex.get(row[0]);
      const previous = rows[i - 1][4];
      if (mi == null || mi < 64) { i += 1; continue; }
      let pivot = 0, floor = Infinity, volume10 = 0;
      for (let k = i - o.base; k < i; k += 1) { pivot = Math.max(pivot, rows[k][2]); floor = Math.min(floor, rows[k][3]); }
      for (let k = i - 10; k < i; k += 1) volume10 += rows[k][5] / 10;
      const s50 = sma(rows, i, 50), s100 = sma(rows, i, 100), s200 = sma(rows, i, 200);
      const close = row[4];
      const ok = close > pivot && previous <= pivot && close <= pivot * o.chase
        && (pivot - floor) / pivot <= o.maxDepth && row[5] >= o.volume * volume10
        && close > s50 && close > s200 && close >= o.minPrice && volume10 * close >= o.minDollar
        && (!o.strength || close / rows[i - 63][4] > market[mi][4] / market[mi - 63][4])
        && (!o.regime || market[mi][4] > marketAverage[mi]);
      if (!ok) { i += 1; continue; }
      // Stop is the low of the breakout day; an average just under it (up to 2%) takes its place.
      const near = [s50, s100, s200].filter(value => value < row[3] && value >= row[3] * 0.98);
      let stop = near.length ? Math.min(...near) : row[3];
      const target = pivot + (pivot - floor);
      const risk = close - stop;
      if (!(risk > 0) || (target - close) / risk < o.minRR) { i += 1; continue; }
      const start = i + 1;
      const entry = (o.entry === "close" ? close : rows[start][1]) * (1 + o.slip);
      let price = null, j = start, why = "open";
      for (; j < rows.length; j += 1) {
        const bar = rows[j];
        if (o.exit === "target" && bar[2] >= target) { price = Math.max(target, bar[1]); why = "target"; break; }
        const m = marketIndex.get(bar[0]);
        const average = sma(rows, j, 50);
        if (o.exit === "trail" && bar[4] > entry) stop = Math.max(stop, average);
        const broken = bar[4] < stop;
        const weak = o.regimeExit && m != null && market[m][4] < marketAverage[m];
        if (broken || weak) {
          if (o.entry === "close") price = bar[4];
          else if (rows[j + 1]) { j += 1; price = rows[j][1]; }
          else break;
          why = broken ? "stop" : "market";
          break;
        }
      }
      if (price == null) break; // still open at the end of the data
      price *= 1 - o.slip;
      const from = marketIndex.get(rows[start][0]), to = marketIndex.get(rows[j][0]);
      trades.push({
        symbol, day: rows[start][0], end: rows[j][0], days: j - start + 1, why,
        pct: price / entry - 1, r: (price - entry) / risk,
        qqq: from != null && to != null ? market[to][1] / market[from][1] - 1 : 0
      });
      i = j + 1;
    }
  }
  return trades.sort((a, b) => a.day - b.day || a.symbol.localeCompare(b.symbol));
}

export function summarize(trades) {
  const n = trades.length;
  if (!n) return { n };
  const mean = list => list.reduce((sum, value) => sum + value, 0) / (list.length || 1);
  const wins = trades.filter(trade => trade.pct > 0), losses = trades.filter(trade => trade.pct <= 0);
  // Trades of the same month move together, so the error is taken over months.
  const months = {};
  for (const trade of trades) (months[new Date(trade.day * 864e5).toISOString().slice(0, 7)] ||= []).push(trade.pct);
  const average = mean(trades.map(trade => trade.pct));
  const error = Math.sqrt(Object.values(months).reduce((sum, list) => sum + list.reduce((s, v) => s + v - average, 0) ** 2, 0)) / n;
  const p = value => Math.round(value * 1e4) / 100;
  return {
    n, win: p(wins.length / n), avg: p(average), se: p(error), avgWin: p(mean(wins.map(t => t.pct))), avgLoss: p(mean(losses.map(t => t.pct))),
    r: Math.round(mean(trades.map(t => t.r)) * 100) / 100, qqq: p(mean(trades.map(t => t.qqq))), days: Math.round(mean(trades.map(t => t.days)) * 10) / 10
  };
}

// $1000 account, equal slots, fixed fee per order, open positions carried at cost.
export function account(trades, { slots = 3, fee = 1.5, start = 1000 } = {}) {
  let cash = start, open = [], peak = start, fall = 0, taken = 0;
  const settle = day => {
    for (const trade of open.filter(item => item.end <= day).sort((a, b) => a.end - b.end)) {
      cash += trade.value * (1 + trade.pct) - fee;
      open = open.filter(item => item !== trade);
      const equity = cash + open.reduce((sum, item) => sum + item.value, 0);
      peak = Math.max(peak, equity); fall = Math.max(fall, 1 - equity / peak);
    }
  };
  for (const trade of trades) {
    settle(trade.day);
    const equity = cash + open.reduce((sum, item) => sum + item.value, 0);
    const value = Math.min(equity / slots, cash - fee);
    if (open.length >= slots || value < 50) continue;
    cash -= value + fee; taken += 1;
    open.push({ ...trade, value });
  }
  settle(Infinity);
  return { end: Math.round(cash), taken, fall: Math.round(fall * 1000) / 10 };
}

// Same-day signals compete for the slots, so the account is run over many random orders of each day.
export function shuffledAccounts(trades, options = {}, runs = 200) {
  const results = Array.from({ length: runs }, () => account(
    trades.map(trade => [trade.day, Math.random(), trade]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(item => item[2]), options
  ));
  const at = (key, share) => results.map(item => item[key]).sort((a, b) => a - b)[Math.floor(share * (runs - 1))];
  return { p10: at("end", 0.1), median: at("end", 0.5), p90: at("end", 0.9), fall: at("fall", 0.5) };
}

export function report(data) {
  const day = date => Date.parse(date) / 864e5;
  const cut = day("2017-01-01"), now = day("2026-01-01");
  const funds = "SPY QQQ IWM DIA SMH SOXX XLK XLF XLE XLV XLI XLY XLP XLU XLB GLD SLV TLT EFA EEM EWT EPU".split(" ");
  const stocks = Object.keys(data).filter(symbol => !funds.includes(symbol) && symbol !== "ARKK");
  const variants = {
    main: {}, trail: { exit: "trail" }, closeEntry: { entry: "close" }, noVolume: { volume: 0 }, noStrength: { strength: false },
    noRegime: { regime: false, regimeExit: false }, keepInWeakMarket: { regimeExit: false }, depth25: { maxDepth: 0.25 }, funds: { symbols: funds }
  };
  return Object.fromEntries(Object.entries(variants).map(([name, options]) => {
    const all = runTrendClub(data, { symbols: stocks, ...options });
    const early = all.filter(t => t.day < cut), late = all.filter(t => t.day >= cut);
    return [name, { early: summarize(early), late: summarize(late), y2026: summarize(all.filter(t => t.day >= now)), account: shuffledAccounts(late) }];
  }));
}

if (typeof process !== "undefined" && process.argv?.[1]?.endsWith("trend_club_test.mjs")) {
  const { readFileSync } = await import("node:fs");
  console.log(JSON.stringify(report(JSON.parse(readFileSync(process.argv[2], "utf8"))), null, 1));
}
