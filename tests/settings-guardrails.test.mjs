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

test("saving liveGuardrails and switching a sleeve to browser_live persist across refresh", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-settings-guardrails-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  const headers = { "Content-Type": "application/json", Origin: url };
  try {
    await waitForServer(url, child);
    const before = await (await fetch(`${url}/api/risk-policy`)).json();
    assert.equal(before.liveGuardrails.maxLiveOrderValue, 10);
    assert.equal(before.liveGuardrails.maxLiveOrdersPerDay, 3);

    const saved = await fetch(`${url}/api/risk-policy`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        liveGuardrails: {
          maxLiveOrderValue: 100,
          maxLiveOrdersPerDay: 5,
          maxSlippagePercent: 0.5,
          requireDomCalibration: true
        }
      })
    });
    assert.equal(saved.status, 200);
    const savedBody = await saved.json();
    assert.equal(savedBody.liveGuardrails.maxLiveOrderValue, 100);
    assert.equal(savedBody.liveGuardrails.maxLiveOrdersPerDay, 5);
    assert.equal(savedBody.liveGuardrails.maxSlippagePercent, 0.5);

    const reloaded = await (await fetch(`${url}/api/risk-policy`)).json();
    assert.equal(reloaded.liveGuardrails.maxLiveOrderValue, 100);
    assert.equal(reloaded.liveGuardrails.maxLiveOrdersPerDay, 5);
    const statusAfterSave = await (await fetch(`${url}/api/bot/status`)).json();
    assert.equal(statusAfterSave.policy.liveGuardrails.maxLiveOrderValue, 100);
    assert.equal(statusAfterSave.policy.liveGuardrails.maxLiveOrdersPerDay, 5);
    const diskPolicy = JSON.parse(await fs.readFile(path.join(directory, "risk-policy.json"), "utf8"));
    assert.equal(diskPolicy.liveGuardrails.maxLiveOrderValue, 100);
    assert.equal(diskPolicy.liveGuardrails.maxLiveOrdersPerDay, 5);

    const blocked = await fetch(`${url}/api/bot/sleeves/sleeve-1`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ executionMode: "browser_live" })
    });
    assert.equal(blocked.status, 400);
    assert.match((await blocked.json()).error, /kalibrasyon/i);

    const calibrated = await fetch(`${url}/api/atlas/order-panel-schema`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        pageOrigin: "https://atlas.getmidas.com",
        capturedAt: "2026-12-23T12:00:00.000Z",
        candidates: [
          { tag: "span", text: "AAPL", selector: "#symbol", kinds: ["symbol"] },
          { tag: "button", text: "Al", selector: "#al", kinds: ["buy"] },
          { tag: "button", text: "Sat", selector: "#sat", kinds: ["sell"] },
          { tag: "input", placeholder: "Tutar", selector: "#tutar", kinds: ["amount"] },
          { tag: "span", text: "$10", selector: "#price", kinds: ["price"] },
          { tag: "button", text: "Emri Gönder", selector: "#gonder", kinds: ["submit"] }
        ]
      })
    });
    assert.equal(calibrated.status, 200);
    assert.equal((await calibrated.json()).calibrated, true);

    const patched = await fetch(`${url}/api/bot/sleeves/sleeve-1`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        name: "Kova 1",
        mode: "day",
        capital: 100,
        maxOrderValue: 100,
        executionMode: "browser_live"
      })
    });
    assert.equal(patched.status, 200);
    const patchedBody = await patched.json();
    assert.equal(patchedBody.sleeves.find(item => item.id === "sleeve-1").executionMode, "browser_live");

    const statusAfterPatch = await (await fetch(`${url}/api/bot/status`)).json();
    assert.equal(statusAfterPatch.sleeves.find(item => item.id === "sleeve-1").executionMode, "browser_live");
    const sleeves = await (await fetch(`${url}/api/bot/sleeves`)).json();
    assert.equal(sleeves.sleeves.find(item => item.id === "sleeve-1").executionMode, "browser_live");
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});
