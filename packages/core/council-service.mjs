import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { runLlmCouncil } from "./llm-council.mjs";

const DEFAULT_MODELS = "liquid/lfm-3-1.7b:free,nvidia/nemotron-3.5-super-vl:free";
const runCommand = promisify(execFile);
const INSTRUCTIONS = "Analyze only the supplied historical data for a paper simulation. Return a JSON object with action (BUY, SELL or HOLD), symbol, rationale (at least 12 characters), confidence (0 to 1), and evidence (nonempty array of input references). If evidence is weak, return HOLD.";

export async function configuredGeminiProvider(fetcher = fetch) {
  const key = await readCouncilKey("Atlas Trading Gemini Free", "atlas-council");
  if (!key) return null;
  const model = "gemini-3.5-flash-lite";
  return {
    providerId: "google",
    model,
    async run(packet) {
      const response = await fetcher(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(45000),
        redirect: "error",
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: INSTRUCTIONS }] },
          contents: [{ role: "user", parts: [{ text: JSON.stringify(packet) }] }],
          generationConfig: { responseMimeType: "application/json", maxOutputTokens: 3500 }
        })
      });
      if (!response.ok) throw new Error(`Gemini HTTP ${response.status}`);
      const content = (await response.json()).candidates?.[0]?.content?.parts
        ?.filter(part => !part.thought).map(part => part.text || "").join("");
      return JSON.parse(content);
    }
  };
}

export async function readOpenRouterKey() {
  if (process.env.OPENROUTER_API_KEY) return process.env.OPENROUTER_API_KEY;
  return readCouncilKey("Atlas Trading OpenRouter", "atlas-council");
}

async function readCouncilKey(service, account) {
  if (process.platform !== "darwin") return "";
  try {
    const result = await runCommand("/usr/bin/security", [
      "find-generic-password", "-s", service, "-a", account, "-w"
    ], { timeout: 10000, maxBuffer: 4096 });
    return result.stdout.trim();
  } catch {
    return "";
  }
}

export function configuredProviders(env = process.env, fetcher = fetch) {
  if (!env.OPENROUTER_API_KEY) return [];
  return [...new Set((env.ATLAS_COUNCIL_MODELS || DEFAULT_MODELS).split(",").map(value => value.trim()))]
    .filter(model => /^[a-z0-9-]+\/[a-z0-9.:-]+$/i.test(model) && model.endsWith(":free"))
    .slice(0, 8)
    .map(model => ({
      providerId: model.split("/")[0],
      model,
      async run(packet) {
        const response = await fetcher("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: { Authorization: `Bearer ${env.OPENROUTER_API_KEY}`, "Content-Type": "application/json" },
          signal: AbortSignal.timeout(45000),
          body: JSON.stringify({
            model,
            max_tokens: 3500,
            reasoning: { effort: "low" },
            provider: { max_price: { prompt: 0, completion: 0 } },
            messages: [
              { role: "system", content: INSTRUCTIONS },
              { role: "user", content: JSON.stringify(packet) }
            ]
          })
        });
        if (!response.ok) throw new Error("Model provider failed");
        const content = (await response.json()).choices?.[0]?.message?.content;
        return JSON.parse(content?.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
      }
    }));
}

export async function configuredOptionalProviders(readKey = readCouncilKey, fetcher = fetch) {
  const cloudflareAccount = await readKey("Atlas Trading Cloudflare Free Account", "atlas-council");
  // Mistral Free currently excludes API inference. Keep paid access disabled.
  const definitions = [
    { providerId: "groq", label: "Groq", model: "openai/gpt-oss-120b", url: "https://api.groq.com/openai/v1/chat/completions" },
  ];
  if (/^[0-9a-f]{32}$/i.test(cloudflareAccount || "")) {
    definitions.push({
      providerId: "cloudflare", label: "Cloudflare", model: "@cf/google/gemma-4-26b-a4b-it",
      url: `https://api.cloudflare.com/client/v4/accounts/${cloudflareAccount}/ai/v1/chat/completions`
    });
  }

  const providers = await Promise.all(definitions.map(async ({ providerId, label, model, url }) => {
    // Only provision these dedicated items with accounts/projects on the provider's free plan.
    const key = await readKey(`Atlas Trading ${label} Free`, "atlas-council");
    if (!key) return null;
    return {
      providerId, model,
      async run(packet) {
        const response = await fetcher(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          signal: AbortSignal.timeout(45000),
          redirect: "error",
          body: JSON.stringify({
            model,
            max_tokens: providerId === "cloudflare" ? 1200 : 3500,
            ...(providerId === "cloudflare" ? { chat_template_kwargs: { enable_thinking: false } } : {}),
            messages: [
              { role: "system", content: INSTRUCTIONS },
              { role: "user", content: JSON.stringify(packet) }
            ]
          })
        });
        if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
        const content = (await response.json()).choices?.[0]?.message?.content;
        return JSON.parse(content?.trim().replace(/^```(?:json)?\s*|\s*```$/gi, ""));
      }
    };
  }));
  return providers.filter(Boolean);
}

export async function analyzeMarketHistory({ symbol, history, providers }) {
  if (new Set(providers.map(p => p.providerId)).size < 2) {
    return { status: "unconfigured", action: "HOLD", votes: [], runs: [] };
  }
  const request = { symbol, currency: history.currency, latestDailyPrice: history.price, asOf: history.asOf, adjustedReturns: history.returns };
  const forSymbol = providers.map(provider => ({
    ...provider,
    async run(packet) {
      const result = await provider.run(packet);
      if (result?.symbol !== symbol) throw new Error("Unexpected symbol");
      return result;
    }
  }));
  return runLlmCouncil({ request, providers: forSymbol, minProviders: 2, minAgreement: 2 / 3, timeoutMs: 47000 });
}
