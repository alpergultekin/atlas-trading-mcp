import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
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
