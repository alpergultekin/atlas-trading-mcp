import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAtlasVisibleQuotes } from "../packages/core/atlas-quote-parser.mjs";
import { getQuoteSnapshotPath } from "../packages/core/storage-path.mjs";
import { serverLockPath } from "../packages/core/server-lock.mjs";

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

async function stopChild(child) {
  if (child.exitCode === null && child.signalCode === null) {
    const closed = new Promise(resolve => child.once("close", resolve));
    child.kill("SIGTERM");
    await closed;
  }
}

function requestWithHost({ port, path: requestPath, host, method = "GET", origin }) {
  return new Promise((resolve, reject) => {
    const headers = { Host: host };
    if (origin) headers.Origin = origin;
    const request = http.request({ hostname: "127.0.0.1", port, path: requestPath, method, headers }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

async function withServer(run) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-server-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  try {
    await waitForServer(url, child);
    await run({ directory, port, url, env, child, stderr: () => stderr });
  } catch (error) {
    error.message += stderr ? `\n${stderr}` : "";
    throw error;
  } finally {
    await stopChild(child);
    await fs.rm(directory, { recursive: true, force: true });
  }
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
    await stopChild(child);
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("read API routes reject requests with an invalid Host header", async () => {
  await withServer(async ({ port }) => {
    const paths = [
      "/api/health",
      "/api/atlas/snapshot",
      "/api/atlas/quotes",
      "/api/market/history?symbol=SOXL&market=US",
      "/api/bot/status",
      "/api/bot/performance",
      "/api/risk-policy",
      "/api/paper/ledger",
      "/api/research/candidates",
      "/api/bot/postmortem"
    ];
    for (const requestPath of paths) {
      const denied = await requestWithHost({ port, path: requestPath, host: "evil.example" });
      assert.equal(denied.status, 403, requestPath);
      const allowed = await requestWithHost({ port, path: requestPath, host: `127.0.0.1:${port}` });
      assert.notEqual(allowed.status, 403, requestPath);
    }
    const council = await requestWithHost({
      port,
      path: "/api/council",
      host: `127.0.0.1:${port}`,
      method: "POST",
      origin: `http://127.0.0.1:${port}`
    });
    assert.equal(council.status, 404);
    const research = await requestWithHost({ port, path: "/api/research/status", host: `127.0.0.1:${port}` });
    assert.equal(research.status, 200);
  });
});

test("a second local server cannot start against the same data directory", async () => {
  await withServer(async ({ directory, env }) => {
    const secondPort = await availablePort();
    const second = spawn(process.execPath, [serverPath], {
      env: { ...env, PORT: String(secondPort) },
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stderr = "";
    second.stderr.setEncoding("utf8");
    second.stderr.on("data", chunk => { stderr += chunk; });
    const exitCode = await new Promise(resolve => second.once("close", resolve));
    assert.notEqual(exitCode, 0);
    assert.match(stderr, /zaten çalışıyor/);
    assert.match(stderr, /ikinci bir örnek başlatılamaz/);
    const lock = await fs.readFile(serverLockPath(directory), "utf8");
    assert.match(lock, /^\d+\n$/);
  });
});

test("a stale server lock from a dead process can be taken over", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-server-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const dead = spawn(process.execPath, ["-e", "process.exit(0)"], { stdio: "ignore" });
  const deadPid = dead.pid;
  await new Promise(resolve => dead.once("close", resolve));
  await fs.writeFile(serverLockPath(directory), `${deadPid}\n`);
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", chunk => { stderr += chunk; });
  try {
    await waitForServer(url, child);
    const lockPid = Number((await fs.readFile(serverLockPath(directory), "utf8")).trim());
    assert.equal(lockPid, child.pid);
  } catch (error) {
    error.message += stderr ? `\n${stderr}` : "";
    throw error;
  } finally {
    await stopChild(child);
    await fs.rm(directory, { recursive: true, force: true });
  }
});
