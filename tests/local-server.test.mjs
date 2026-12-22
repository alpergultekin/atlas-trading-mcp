import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAtlasVisibleQuotes } from "../packages/core/atlas-quote-parser.mjs";
import { getQuoteSnapshotPath } from "../packages/core/storage-path.mjs";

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

test("local server exposes fresh Atlas watchlist quotes from the separate file", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-server-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  try {
    const snapshot = parseAtlasVisibleQuotes({
      schema: "atlas.visible-quotes.v1",
      pageOrigin: "https://atlas.getmidas.com",
      capturedAt: new Date().toISOString(),
      headers: ["Symbol", "Price", "Market"],
      rows: [["QQQ", "$510.25", "NASDAQ"]]
    });
    await fs.writeFile(getQuoteSnapshotPath(process.platform, os.homedir(), env), JSON.stringify(snapshot));
    await waitForServer(url, child);
    const response = await fetch(`${url}/api/atlas/quotes`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.connected, true);
    assert.equal(body.snapshot.quotes[0].symbol, "QQQ");
    assert.equal(body.snapshot.sourceTimestamp, null);
    const councilModule = await fetch(`${url}/council-engine.mjs`);
    assert.equal(councilModule.status, 200);
    assert.match(await councilModule.text(), /buildLocalCouncil/);
    const health = await (await fetch(`${url}/api/health`)).json();
    assert.equal(health.execution, "disabled");
    assert.equal(health.watchlistQuotes, "visible-capture-enabled");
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
