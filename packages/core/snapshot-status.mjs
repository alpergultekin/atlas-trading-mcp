// Atlas quotes stay fresh across background-tab timer throttling and MV3 alarm
// cadence (Chrome alarms fire at most every 30s). 90s still fails closed when
// the Atlas tab is closed or the extension stops pushing visible quotes.
export const ATLAS_QUOTE_MAX_AGE_MS = 90_000;

export function evaluateSnapshotFreshness(snapshot, now = Date.now(), maxAgeMs = ATLAS_QUOTE_MAX_AGE_MS) {
  const capturedAt = Date.parse(snapshot?.capturedAt || "");
  const receivedAt = Date.parse(snapshot?.receivedAt || "");
  const timestampsValid = Number.isFinite(capturedAt) && Number.isFinite(receivedAt) && Number.isFinite(now);
  const captureAgeMs = timestampsValid ? now - capturedAt : null;
  const receiveAgeMs = timestampsValid ? now - receivedAt : null;
  const stale = !timestampsValid || captureAgeMs < 0 || receiveAgeMs < 0 || captureAgeMs > maxAgeMs || receiveAgeMs > maxAgeMs;
  return {
    connected: !stale,
    stale,
    ageMs: timestampsValid ? Math.max(0, captureAgeMs) : null,
    receiveAgeMs: timestampsValid ? Math.max(0, receiveAgeMs) : null,
    lastReadAt: timestampsValid ? new Date(capturedAt).toISOString() : null,
    sourceTimestamp: null
  };
}
