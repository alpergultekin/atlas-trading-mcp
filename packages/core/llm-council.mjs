const ACTIONS = new Set(["BUY", "SELL", "HOLD"]);

function validateResponse(response) {
  if (!response || !ACTIONS.has(response.action)) return "Decision must be BUY, SELL, or HOLD";
  if (typeof response.symbol !== "string" || !/^[A-Z][A-Z0-9.-]{0,11}$/.test(response.symbol)) return "A valid uppercase symbol is required";
  if (typeof response.rationale !== "string" || response.rationale.trim().length < 12) return "A reasoned rationale is required";
  if (!Number.isFinite(response.confidence) || response.confidence < 0 || response.confidence > 1) return "Confidence must be between 0 and 1";
  if (!Array.isArray(response.evidence) || response.evidence.length === 0) return "At least one evidence reference is required";
  return null;
}

function callWithTimeout(provider, request, timeoutMs) {
  let timeout;
  const timedOut = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error("provider_timeout")), timeoutMs);
  });
  return Promise.race([
    Promise.resolve().then(() => provider.run(structuredClone(request))),
    timedOut
  ]).finally(() => clearTimeout(timeout));
}

/**
 * Sends the same request packet to configured LLM runs, normalizes replies, and
 * counts at most one vote per provider. It does not make a broker or trade call.
 */
export async function runLlmCouncil({ request, providers, minProviders = 3, minAgreement = 0.6, timeoutMs = 20_000 }) {
  if (!request || typeof request !== "object") throw new Error("A structured council request is required");
  if (!Array.isArray(providers) || providers.length === 0) throw new Error("At least one LLM provider is required");
  if (!Number.isInteger(minProviders) || minProviders < 2) throw new Error("At least two distinct providers must be required");
  if (!Number.isFinite(minAgreement) || minAgreement < 0.5 || minAgreement > 1) throw new Error("Agreement threshold must be between 0.5 and 1");
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) throw new Error("Provider timeout must be between 100 ms and 120 seconds");
  if (providers.some(provider => typeof provider?.providerId !== "string" || !provider.providerId || typeof provider.model !== "string" || typeof provider.run !== "function")) {
    throw new Error("Every provider run needs providerId, model, and run(request)");
  }

  const runs = await Promise.all(providers.map(async provider => {
    try {
      const response = await callWithTimeout(provider, request, timeoutMs);
      const validationError = validateResponse(response);
      if (validationError) return { providerId: provider.providerId, model: provider.model, status: "invalid", error: validationError };
      return { providerId: provider.providerId, model: provider.model, status: "ok", response };
    } catch (error) {
      return { providerId: provider.providerId, model: provider.model, status: "error", error: error?.message === "provider_timeout" ? "Provider timed out" : "Provider request failed" };
    }
  }));

  const byProvider = new Map();
  for (const run of runs) {
    if (!byProvider.has(run.providerId)) byProvider.set(run.providerId, []);
    byProvider.get(run.providerId).push(run);
  }
  const votes = [];
  const conflictingProviders = [];
  for (const [providerId, providerRuns] of byProvider) {
    const successful = providerRuns.filter(run => run.status === "ok");
    if (!successful.length) continue;
    const decisions = new Set(successful.map(run => `${run.response.action}:${run.response.symbol}`));
    if (decisions.size !== 1) {
      conflictingProviders.push(providerId);
      continue;
    }
    const first = successful[0].response;
    votes.push({ providerId, action: first.action, symbol: first.symbol, runs: successful.length });
  }

  const counts = new Map();
  for (const vote of votes) {
    const key = `${vote.action}:${vote.symbol}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const winner = [...counts].sort((a, b) => b[1] - a[1])[0];
  const agreement = votes.length && winner ? winner[1] / votes.length : 0;
  const enoughProviders = votes.length >= minProviders;
  const consensus = enoughProviders && winner && agreement >= minAgreement;
  const [action, symbol] = consensus ? winner[0].split(":") : ["HOLD", null];

  return {
    status: consensus ? "consensus" : enoughProviders ? "no_consensus" : "insufficient_providers",
    action,
    symbol,
    agreement,
    providerCount: votes.length,
    minProviders,
    minAgreement,
    votes,
    conflictingProviders,
    opinions: runs.filter(run => run.status === "ok").map(({ providerId, model, response }) => ({
      providerId,
      model,
      action: response.action,
      symbol: response.symbol,
      rationale: response.rationale,
      confidence: response.confidence,
      evidence: response.evidence
    })),
    runs: runs.map(({ providerId, model, status, error }) => ({ providerId, model, status, ...(error ? { error } : {}) }))
  };
}
