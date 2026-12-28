// Remembers every coin that fell hard together with Bitcoin, bought or not, and what its price did over the next 24 hours.
// The record is data for later research. Nothing here decides a trade.
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
// The price source keeps five days of 5-minute bars.
const GIVE_UP_AFTER = 4 * DAY;

export const SIGNAL_LOG_FILE = "crypto-signals.json";
export const SIGNAL_LOG_LIMIT = 5000;

const STEPS = ["near", "falling", "ready", "bought"];

/** How far a coin got: "near" fell at least half of what the rule asks, "falling" fell enough, "ready" also turned up. */
export function signalStep(hour, { coinDrop }) {
  if (!hour || hour.change > -coinDrop / 2) return null;
  if (hour.change > -coinDrop) return "near";
  return hour.rising ? "ready" : "falling";
}

/**
 * Adds what was seen now, newest first. A coin seen again within an hour is the same fall, so its entry is replaced only
 * when it got further than before.
 */
export function noteSignals(log, seen, now) {
  const next = [...log];
  for (const item of seen) {
    const at = next.findIndex(entry => entry.symbol === item.symbol && now - Date.parse(entry.at) < HOUR);
    const entry = { at: new Date(now).toISOString(), ...item };
    if (at < 0 || next[at].step === "bought") next.unshift(entry);
    else if (STEPS.indexOf(item.step) > STEPS.indexOf(next[at].step)) {
      next.splice(at, 1);
      next.unshift(entry);
    }
  }
  return next.slice(0, SIGNAL_LOG_LIMIT);
}

export const needsOutcome = (entry, now) => entry.after24h === undefined && now - Date.parse(entry.at) >= DAY;

/** Percent change from the noted price after 24 hours and at the lowest point, before costs. Null means no price was found. */
export function withOutcome(entry, bars, now) {
  const from = Date.parse(entry.at), end = from + DAY;
  const last = (bars || []).find(bar => bar.time >= end && bar.time < end + HOUR);
  const between = (bars || []).filter(bar => bar.time >= from && bar.time < end);
  // A hole at the start would hide the lowest point.
  if (last && between.length && between[0].time < from + HOUR) {
    const change = price => Math.round((price / entry.price - 1) * 10_000) / 100;
    return { ...entry, after24h: change(last.open), low24h: change(Math.min(...between.map(bar => bar.low))) };
  }
  return now - from > GIVE_UP_AFTER ? { ...entry, after24h: null, low24h: null } : entry;
}
