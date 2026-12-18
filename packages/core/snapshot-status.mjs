export function evaluateSnapshotFreshness(snapshot, now = Date.now(), maxAgeMs = 30_000) {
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

