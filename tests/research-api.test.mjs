import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverPath = path.join(root, "apps/core/local-server.mjs");

async function availablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve).once("error", reject));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

async function waitForServer(url, child) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error("Local server exited before responding");
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Local server did not become ready");
}

function historyBars(start, step) {
  return Array.from({ length: 80 }, (_, index) => {
    const close = start + index * step;
    return {
      time: Date.parse("2026-09-01T00:00:00.000Z") + index * 86_400_000,
      open: close,
      high: close + 0.4,
      low: close - 0.4,
      close,
      volume: 1_000_000 + index * 1000
    };
  });
}

test("research candidate and postmortem APIs stay local, paper-only, and readable", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-research-api-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  await fs.writeFile(path.join(directory, "daily-history.json"), JSON.stringify({
    SPY: historyBars(100, 0.4),
    QQQ: historyBars(110, 0.45),
    NVDA: historyBars(40, 0.5),
    SOXL: historyBars(30, 0.2)
  }));
  await fs.writeFile(path.join(directory, "decision-log.jsonl"), [
    JSON.stringify({ time: "2026-12-22T15:00:00.000Z", mode: "momentum", symbol: "NVDA", action: "buy", quantity: 0, price: 50, reason: "Veri eski veya yok · yeni giriş yok", checks: [{ name: "dataFreshness", passed: false }], execution: "paper" }),
    JSON.stringify({ time: "2026-12-22T15:01:00.000Z", mode: "momentum", symbol: null, action: "hold", quantity: 0, reason: "Bekle", checks: [], execution: "paper" })
  ].join("\n") + "\n");
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  try {
    await waitForServer(url, child);
    const candidates = await fetch(`${url}/api/research/candidates?symbols=NVDA,SOXL`);
    assert.equal(candidates.status, 200);
    const candidateBody = await candidates.json();
    assert.equal(candidateBody.execution, "paper");
    assert.equal(candidateBody.liveExecution, "locked");
    assert.ok(["risk_on", "neutral", "risk_off"].includes(candidateBody.regime));
    assert.ok(candidateBody.candidates.some(item => item.symbol === "NVDA"));
    assert.equal(typeof candidateBody.candidates[0].score, "number");
    const postmortem = await fetch(`${url}/api/bot/postmortem`);
    assert.equal(postmortem.status, 200);
    const review = await postmortem.json();
    assert.equal(review.counts.vetoed, 1);
    assert.equal(review.counts.holds, 1);
    assert.ok(review.highlights.length >= 1);
    const savedPolicy = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Origin: url },
      body: JSON.stringify({ capital: 100, maxOrderValue: 100, maxConsecutiveLosses: 4, blockEntriesInRiskOff: true })
    });
    assert.equal(savedPolicy.status, 200);
    const policy = await savedPolicy.json();
    assert.equal(policy.maxConsecutiveLosses, 4);
    assert.equal(policy.blockEntriesInRiskOff, true);
    const diskCandidates = JSON.parse(await fs.readFile(path.join(directory, "research-candidates.json"), "utf8"));
    assert.equal(diskCandidates.schema, "atlas.research-candidates.v1");
    const brief = await fetch(`${url}/api/research/morning-brief`);
    assert.equal(brief.status, 200);
    const briefBody = await brief.json();
    assert.equal(briefBody.liveExecution, "locked");
    assert.equal(briefBody.enabled, false);
    assert.equal(briefBody.title, "Sabah Özeti");
    assert.ok(briefBody.highlights.length >= 2);
    assert.match(briefBody.highlights.join(" "), /paper|veto|özet|Canlı/i);
  } catch (error) {
    error.message += stderr ? `\n${stderr}` : "";
    throw error;
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});
