import { marketClock } from "./research-schedule.mjs";

// Median share of a full day's volume traded by each minute after the open.
// Measured on 18 large US stocks, 57 sessions, Oct-Dec 2026 (Yahoo 5-minute against daily volume).
// It ends below 1 because the closing auction adds the rest.
const VOLUME_CURVE = [
  [30, 0.142], [45, 0.18], [60, 0.212], [90, 0.269], [120, 0.322], [150, 0.368], [180, 0.407], [210, 0.443],
  [240, 0.482], [270, 0.52], [300, 0.558], [330, 0.596], [345, 0.618], [360, 0.643], [375, 0.676], [385, 0.713], [390, 0.768]
];
const OPEN_MINUTE = 570;

export function volumeShareByMinute(minute, { early = false } = {}) {
  const length = early ? 210 : 390;
  const elapsed = (minute - OPEN_MINUTE) / length * 390;
  // The first half hour says too little about the day, so the raw volume stays.
  if (!(elapsed >= VOLUME_CURVE[0][0])) return null;
  for (let i = 1; i < VOLUME_CURVE.length; i += 1) {
    const [end, share] = VOLUME_CURVE[i];
    const [start, before] = VOLUME_CURVE[i - 1];
    if (elapsed <= end) return before + (share - before) * (elapsed - start) / (end - start);
  }
  return null;
}

// Scales today's unfinished volume to a full-day estimate, so it can be compared with past full days.
export function projectSessionVolume(dailyBars = {}, clock) {
  const share = clock?.phase === "regular" ? volumeShareByMinute(clock.minute, clock) : null;
  if (!share) return dailyBars;
  return Object.fromEntries(Object.entries(dailyBars).map(([symbol, bars]) => {
    const last = Array.isArray(bars) ? bars.at(-1) : null;
    if (!(last?.volume > 0) || marketClock(new Date(last.time)).date !== clock.date) return [symbol, bars];
    return [symbol, [...bars.slice(0, -1), { ...last, volume: last.volume / share }]];
  }));
}
