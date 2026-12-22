import test from "node:test";
import assert from "node:assert/strict";
import { analyzeMarketHistory, configuredProviders } from "../packages/core/council-service.mjs";
import { applyPaperOrder, createPaperAccount, evaluatePaperOrder } from "../packages/core/paper-engine.mjs";

function paperGateFromCouncil({ result, mode, price, account, settings, dailyLoss }) {
  if (mode !== "paper" || result.status !== "consensus" || !["BUY", "SELL"].includes(result.action)) {
    return { account, executed: false, errors: [] };
  }
  const order = { side: result.action.toLowerCase(), symbol: result.symbol, quantity: 1, price, account, settings, dailyLoss };
  const evaluated = evaluatePaperOrder(order);
  if (!evaluated.allowed) return { account, executed: false, errors: evaluated.errors };
  return { account: applyPaperOrder(order), executed: true, errors: [] };
}

test("two independent model responses reach the same paper execution and risk gates used by the dashboard", async () => {
  const packets = [];
  const providers = configuredProviders({
    OPENROUTER_API_KEY: "fixture",
    ATLAS_COUNCIL_MODELS: "openai/fixture:free,google/fixture:free,x-ai/paid-fixture"
  }, async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.ok(body.model.endsWith(":free"));
    assert.deepEqual(body.provider.max_price, { prompt: 0, completion: 0 });
    packets.push(body.messages);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      symbol: "SOXL", action: "BUY", confidence: 0.8, evidence: ["adjustedReturns"], rationale: "Synthetic model integration test."
    }) } }] }) };
  });
  const result = await analyzeMarketHistory({
    symbol: "SOXL", providers, history: { price: 45, currency: "USD", asOf: "2026-12-18", returns: { "1D": 1 } }
  });
  assert.equal(packets.length, 2);
  assert.deepEqual(packets[0], packets[1]);
  assert.equal(result.action, "BUY");
  const settings = { capital: 100, maxOrderValue: 50, maxDailyLossPercent: 3, stopLossPercent: 3 };
  const input = { result, mode: "paper", price: 45, account: createPaperAccount(settings), settings, dailyLoss: 0 };
  const execution = paperGateFromCouncil(input);
  assert.equal(execution.executed, true);
  assert.equal(execution.account.cash, 55);
  assert.equal(execution.account.trades.length, 1);
  for (const override of [{ price: 51 }, { price: null }, { dailyLoss: 3 }, { mode: "live" }, { account: { ...input.account, cash: 40 } }]) {
    const denied = paperGateFromCouncil({ ...input, ...override });
    assert.equal(denied.executed, false);
    assert.equal(denied.account.trades.length, 0);
  }
});

test("optional Council providers run only with dedicated free-plan configuration", async () => {
  const { configuredOptionalProviders } = await import("../packages/core/council-service.mjs");
  assert.deepEqual(await configuredOptionalProviders(async () => ""), []);
  const calls = [];
  const providers = await configuredOptionalProviders(async service => (
    service === "Atlas Trading Cloudflare Free Account" ? "a".repeat(32) : "test-key"
  ), async (url, options) => {
    const request = JSON.parse(options.body);
    calls.push({ url, model: request.model, data: request.messages[1].content });
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"action":"HOLD"}' } }] }) };
  });
  assert.deepEqual(providers.map(provider => provider.providerId), ["groq", "cloudflare"]);
  await Promise.all(providers.map(provider => provider.run({ symbol: "SOXL", currency: "USD" })));
  assert.equal(new Set(calls.map(call => call.data)).size, 1);
  assert.ok(calls.some(call => call.model === "@cf/google/gemma-4-26b-a4b-it"));
});
