import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const hostPath = path.join(root, "apps/native-host/host.mjs");

function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(body.length, 0);
  return Buffer.concat([length, body]);
}

function readFrame(buffer) {
  assert.ok(buffer.length >= 4, "native host should return a length header");
  const size = buffer.readUInt32LE(0);
  assert.equal(buffer.length, size + 4);
  return JSON.parse(buffer.subarray(4).toString("utf8"));
}

function readFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (offset < buffer.length) {
    assert.ok(buffer.length - offset >= 4, "native host should return a full length header");
    const size = buffer.readUInt32LE(offset);
    assert.ok(buffer.length - offset >= size + 4, "native host should return a full frame");
    frames.push(JSON.parse(buffer.subarray(offset + 4, offset + 4 + size).toString("utf8")));
    offset += size + 4;
  }
  return frames;
}

test("native host accepts a valid Chrome extension origin and responds to handshake", async () => {
  const origin = `chrome-extension://${"a".repeat(32)}`;
  const child = spawn(process.execPath, [hostPath, origin], { stdio: ["pipe", "pipe", "pipe"] });
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", chunk => stdout.push(chunk));
  child.stderr.on("data", chunk => stderr.push(chunk));
  child.stdin.end(encodeFrame({ type: "atlas.bridge.hello.v1" }));
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(exitCode, 0, Buffer.concat(stderr).toString("utf8"));
  const response = readFrame(Buffer.concat(stdout));
  assert.equal(response.ok, true);
  assert.equal(response.host, "com.alpergultekin.atlas_trading");
});

test("native host rejects an invalid extension origin", async () => {
  const child = spawn(process.execPath, [hostPath, "https://example.com"], { stdio: ["ignore", "pipe", "pipe"] });
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  assert.equal(exitCode, 2);
});

test("native host stores portfolio and watchlist quotes in separate files", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-native-host-"));
  const origin = `chrome-extension://${"a".repeat(32)}`;
  const child = spawn(process.execPath, [hostPath, origin], {
    env: { ...process.env, ATLAS_TRADING_HOME: directory },
    stdio: ["pipe", "pipe", "pipe"]
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", chunk => stdout.push(chunk));
  child.stderr.on("data", chunk => stderr.push(chunk));
  const portfolio = {
    schema: "atlas.visible-table.v1",
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt: "2026-12-18T13:00:00.000Z",
    headers: ["Varlık", "Adet", "Fiyat", "Ort. Maliyet", "Pozisyon"],
    rows: [["SOXL", "2", "$43.11", "$20.00", "$86.22"]]
  };
  const quotes = {
    schema: "atlas.visible-quotes.v1",
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt: "2026-12-18T13:00:01.000Z",
    headers: ["Sembol", "Fiyat", "Piyasa"],
    rows: [["QQQ", "$510.25", "NASDAQ"]]
  };
  child.stdin.end(Buffer.concat([encodeFrame(portfolio), encodeFrame(quotes)]));
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  try {
    assert.equal(exitCode, 0, Buffer.concat(stderr).toString("utf8"));
    const responses = readFrames(Buffer.concat(stdout));
    assert.equal(responses.length, 2);
    assert.equal(responses[0].schema, "atlas.portfolio-snapshot.v1");
    assert.equal(responses[1].schema, "atlas.quote-snapshot.v1");
    const positions = JSON.parse(await fs.readFile(path.join(directory, "latest-atlas-snapshot.json"), "utf8"));
    const savedQuotes = JSON.parse(await fs.readFile(path.join(directory, "latest-atlas-quotes.json"), "utf8"));
    const quoteStats = await fs.stat(path.join(directory, "latest-atlas-quotes.json"));
    assert.equal(positions.positions[0].symbol, "SOXL");
    assert.equal(savedQuotes.quotes[0].symbol, "QQQ");
    assert.equal(savedQuotes.sourceTimestamp, null);
    assert.equal(quoteStats.mode & 0o777, 0o600);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
