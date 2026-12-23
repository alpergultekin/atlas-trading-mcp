import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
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

function requestWithHost(port, pathname, host) {
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: "127.0.0.1", port, path: pathname, method: "GET", headers: { Host: host } }, res => {
      res.resume();
      res.on("end", () => resolve(res.statusCode));
    });
    req.on("error", reject);
    req.end();
  });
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

test("bot and risk-policy APIs persist paper state and keep live execution locked", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-bot-api-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  const headers = { "Content-Type": "application/json", Origin: url };
  try {
    await waitForServer(url, child);
    assert.equal(await requestWithHost(port, "/api/bot/status", "evil.example"), 403);
    assert.equal(await requestWithHost(port, "/api/risk-policy", `127.0.0.1:${port}`), 200);
    const putWithoutOrigin = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ capital: 100 })
    });
    assert.equal(putWithoutOrigin.status, 403);
    const qualificationWithoutOrigin = await fetch(`${url}/api/paper/qualification`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ minSessions: 30 })
    });
    assert.equal(qualificationWithoutOrigin.status, 403);
    const policy = await (await fetch(`${url}/api/risk-policy`)).json();
    assert.equal(policy.capital, 100);
    assert.equal(policy.minConvictionScore, 65);
    assert.equal(policy.convictionStopLossPct, 14);
    assert.equal(policy.maxConcurrentPositions, 1);
    assert.equal(policy.riskPerTradePct, 1);
    assert.equal(policy.nightlyResearchEnabled, false);
    assert.equal(policy.convictionEnabled, true);
    assert.equal(policy.extendedHoursEnabled, true);
    assert.deepEqual(policy.convictionWeights, {
      trend: 20,
      relativeStrength: 20,
      rvol: 15,
      consolidation: 15,
      liquidityVolatility: 10,
      fundamentals: 10,
      newsSocial: 10
    });
    const weighted = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        ...policy,
        convictionWeights: { trend: 30, relativeStrength: 20, rvol: 10, consolidation: 10, liquidityVolatility: 10, fundamentals: 10, newsSocial: 10 }
      })
    });
    assert.equal(weighted.status, 200);
    assert.equal((await weighted.json()).convictionWeights.trend, 30);
    const saved = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ ...policy, maxOpenPositions: 2, allowedSymbols: ["AAPL"] })
    });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).maxOpenPositions, 2);
    const invalid = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ capital: -5 })
    });
    assert.equal(invalid.status, 400);
    const invalidConviction = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ convictionEnabled: "yes" })
    });
    assert.equal(invalidConviction.status, 400);
    assert.match((await invalidConviction.json()).error, /Conviction katmanı/);
    const disabled = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ convictionEnabled: false })
    });
    assert.equal(disabled.status, 200);
    assert.equal((await disabled.json()).convictionEnabled, false);
    const restored = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ convictionEnabled: true })
    });
    assert.equal(restored.status, 200);
    assert.equal((await restored.json()).convictionEnabled, true);
    const invalidExtended = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ extendedHoursEnabled: "yes" })
    });
    assert.equal(invalidExtended.status, 400);
    assert.match((await invalidExtended.json()).error, /Uzatılmış saatler/);
    const disabledExtended = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ extendedHoursEnabled: false })
    });
    assert.equal(disabledExtended.status, 200);
    assert.equal((await disabledExtended.json()).extendedHoursEnabled, false);
    const restoredExtended = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ extendedHoursEnabled: true })
    });
    assert.equal(restoredExtended.status, 200);
    assert.equal((await restoredExtended.json()).extendedHoursEnabled, true);
    const status = await (await fetch(`${url}/api/bot/status`)).json();
    assert.equal(status.liveLocked, true);
    assert.equal(status.execution, "paper");
    assert.equal(status.modes.length, 7);
    assert.equal(status.activeSleeveId, "sleeve-1");
    assert.equal(Array.isArray(status.sleeves), true);
    assert.equal(status.sleeves.length >= 1, true);
    assert.equal(typeof status.combined.totalEquity, "number");
    const sleeves = await (await fetch(`${url}/api/bot/sleeves`)).json();
    assert.equal(sleeves.liveLocked, true);
    const created = await fetch(`${url}/api/bot/sleeves`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Trend kovası", mode: "trend_following", capital: 7000, maxOrderValue: 7000 })
    });
    assert.equal(created.status, 200);
    const createdBody = await created.json();
    assert.equal(createdBody.sleeves.length, 2);
    const patchWithoutOrigin = await fetch(`${url}/api/bot/sleeves/sleeve-2`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Trend" })
    });
    assert.equal(patchWithoutOrigin.status, 403);
    const mode = await fetch(`${url}/api/bot/mode`, { method: "POST", headers, body: JSON.stringify({ mode: "breakout" }) });
    assert.equal(mode.status, 200);
    const sector = await fetch(`${url}/api/bot/mode`, { method: "POST", headers, body: JSON.stringify({ mode: "sector" }) });
    assert.equal(sector.status, 200);
    assert.equal((await sector.json()).mode, "sector");
    const swing = await fetch(`${url}/api/bot/mode`, { method: "POST", headers, body: JSON.stringify({ mode: "swing" }) });
    assert.equal(swing.status, 200);
    const trend = await fetch(`${url}/api/bot/mode`, { method: "POST", headers, body: JSON.stringify({ mode: "trend_following" }) });
    assert.equal(trend.status, 200);
    assert.equal((await trend.json()).mode, "trend_following");
    const aggressive = await fetch(`${url}/api/bot/mode`, { method: "POST", headers, body: JSON.stringify({ mode: "aggressive_momentum" }) });
    assert.equal(aggressive.status, 200);
    assert.equal((await aggressive.json()).mode, "aggressive_momentum");
    const cycleWithoutOrigin = await fetch(`${url}/api/bot/cycle`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(cycleWithoutOrigin.status, 403);
    const cycle = await fetch(`${url}/api/bot/cycle`, { method: "POST", headers, body: "{}" });
    assert.equal(cycle.status, 200);
    const cycleBody = await cycle.json();
    assert.equal(cycleBody.liveLocked, true);
    assert.equal(cycleBody.execution, "paper");
    const statusAfter = await (await fetch(`${url}/api/bot/status`)).json();
    assert.equal(statusAfter.priorityModes[0].id, "swing");
    assert.ok(statusAfter.pipeline);
    assert.ok(statusAfter.conviction);
    assert.equal(statusAfter.conviction.minConvictionScore, 65);
    assert.equal(statusAfter.conviction.maxConcurrentPositions, 1);
    assert.equal(statusAfter.conviction.enabled, true);
    assert.equal(statusAfter.policy.convictionEnabled, true);
    assert.equal(statusAfter.policy.extendedHoursEnabled, true);
    assert.ok(["atlas-live", "yahoo-extended", "none"].includes(statusAfter.dataSource));
    assert.ok(statusAfter.sessionPhase);
    assert.equal(typeof statusAfter.pipeline.screenedCount, "number");
    if (statusAfter.dataSource === "none") {
      assert.equal(statusAfter.pipeline.screenedCount, 0);
      assert.match(statusAfter.pipeline.scanReason, /bağlı değil|veri eski|Yahoo|eski/);
    } else {
      assert.equal(statusAfter.dataSource, "yahoo-extended");
      assert.ok(statusAfter.pipeline.screenedCount >= 1);
    }
    assert.equal(typeof statusAfter.conviction.openPositions, "number");
    const killed = await fetch(`${url}/api/bot/kill-switch`, { method: "POST", headers, body: JSON.stringify({ enabled: true }) });
    assert.equal(killed.status, 200);
    assert.equal((await killed.json()).killSwitch, true);
    const ledger = await (await fetch(`${url}/api/paper/ledger`)).json();
    assert.equal(ledger.execution, "paper");
    const decisions = await (await fetch(`${url}/api/bot/decisions`)).json();
    assert.equal(decisions.execution, "paper");
    const qualification = await (await fetch(`${url}/api/paper/qualification`)).json();
    assert.equal(qualification.liveLocked, true);
    const broker = await fetch(`${url}/api/bot/executor`, { method: "POST", headers, body: JSON.stringify({ executor: "broker" }) });
    assert.equal(broker.status, 409);
    assert.match((await broker.json()).error, /devre dışı|kilitli/);
    const resetWithoutOrigin = await fetch(`${url}/api/bot/reset-paper`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
    assert.equal(resetWithoutOrigin.status, 403);
    const reset = await fetch(`${url}/api/bot/reset-paper`, { method: "POST", headers, body: "{}" });
    assert.equal(reset.status, 200);
    const resetBody = await reset.json();
    assert.equal(resetBody.liveLocked, true);
    assert.equal(resetBody.execution, "paper");
    assert.equal(resetBody.ledger.positions.length, 0);
    assert.equal(resetBody.ledger.trades.length, 0);
    assert.equal(resetBody.ledger.cash, resetBody.policy.capital);
    assert.equal(resetBody.ledger.equity, resetBody.policy.capital);
    const brokerAfterReset = await fetch(`${url}/api/bot/executor`, { method: "POST", headers, body: JSON.stringify({ executor: "broker" }) });
    assert.equal(brokerAfterReset.status, 409);
    const diskPolicy = JSON.parse(await fs.readFile(path.join(directory, "risk-policy.json"), "utf8"));
    assert.equal(diskPolicy.killSwitch, true);
    const diskLedger = JSON.parse(await fs.readFile(path.join(directory, "paper-ledger.json"), "utf8"));
    assert.equal(diskLedger.schema, "atlas.paper-ledger.v1");
    const history = {};
    const closes = Array.from({ length: 80 }, (_, index) => 100 + index * 0.15);
    history.SPY = closes.map((close, index) => ({
      time: Date.parse("2026-06-01T20:00:00.000Z") + index * 86_400_000,
      open: close, high: close + 0.4, low: close - 0.4, close, volume: 1_000_000
    }));
    history.QQQ = history.SPY;
    for (const symbol of ["IWM", "XLK", "XLF", "XLE", "XLV", "SMH", "DIA"]) history[symbol] = history.SPY;
    await fs.writeFile(path.join(directory, "daily-history.json"), JSON.stringify(history));
    const ledgerBefore = await fs.readFile(path.join(directory, "paper-ledger.json"), "utf8");
    assert.equal(await requestWithHost(port, "/api/bot/backtest?mode=swing&symbol=SPY", "evil.example"), 403);
    const backtest = await fetch(`${url}/api/bot/backtest?mode=swing&symbol=SPY`);
    assert.equal(backtest.status, 200);
    const backtestBody = await backtest.json();
    assert.equal(backtestBody.liveLocked, true);
    assert.equal(backtestBody.execution, "paper");
    assert.equal(backtestBody.sameEngine, true);
    assert.equal(backtestBody.mode, "swing");
    assert.equal(backtestBody.symbol, "SPY");
    assert.match(backtestBody.summary, /Eğitim|Canlı defter/);
    const ledgerAfter = await fs.readFile(path.join(directory, "paper-ledger.json"), "utf8");
    assert.equal(ledgerAfter, ledgerBefore);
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
