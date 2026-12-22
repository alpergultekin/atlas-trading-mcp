#!/usr/bin/env node
import {parseAtlasVisibleChart} from "../../packages/core/atlas-chart-parser.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseAtlasVisibleTable } from "../../packages/core/atlas-parser.mjs";
import { parseAtlasVisibleQuotes } from "../../packages/core/atlas-quote-parser.mjs";
import { getDataDirectory } from "../../packages/core/storage-path.mjs";

const MAX_FRAME_BYTES = 1024 * 1024;
const EXPECTED_HOST = "com.alpergultekin.atlas_trading";
const callerOrigin = process.argv[2] || "";
if (!/^chrome-extension:\/\/[a-p]{32}$/.test(callerOrigin)) {
  process.stderr.write("Invalid or missing Chrome extension origin\n");
  process.exit(2);
}

function send(value) {
  const body = Buffer.from(JSON.stringify(value), "utf8");
  if (body.length > MAX_FRAME_BYTES) return;
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  process.stdout.write(Buffer.concat([header, body]));
}

async function writeSnapshot(normalized, fileName) {
  const directory = getDataDirectory();
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  await fs.chmod(directory, 0o700).catch(() => {});
  const destination = path.join(directory, fileName);
  const temporary = path.join(directory, `.snapshot-${process.pid}.tmp`);
  await fs.writeFile(temporary, JSON.stringify(normalized), { mode: 0o600, flag: "w" });
  await fs.chmod(temporary, 0o600).catch(() => {});
  await fs.rename(temporary, destination);
  return normalized;
}

async function saveSnapshot(payload) {
  return writeSnapshot(parseAtlasVisibleTable(payload), "latest-atlas-snapshot.json");
}

async function saveQuoteSnapshot(payload) {
  return writeSnapshot(parseAtlasVisibleQuotes(payload), "latest-atlas-quotes.json");
}

async function saveChart(payload) {
  const chart=parseAtlasVisibleChart(payload);
  const dir=getDataDirectory(),file=path.join(dir,"atlas-chart-history.json");
  let history=[];
  try{history=JSON.parse(await fs.readFile(file,"utf8"));}catch(error){if(error.code!=="ENOENT")throw error;}
  if(!Array.isArray(history))throw Error("Geçersiz grafik arşivi");
  const key=x=>x.symbol+"/"+x.bucket;
  const map=new Map(history.map(x=>[key(x),x]));
  const previous=map.get(key(chart));
  if(!previous||Date.parse(previous.capturedAt)<Date.parse(chart.capturedAt))map.set(key(chart),chart);
  history=[...map.values()].sort((a,b)=>a.capturedAt.localeCompare(b.capturedAt)).slice(-12000);
  await writeSnapshot(chart,"latest-atlas-chart.json");
  await writeSnapshot(history,"atlas-chart-history.json");
  return chart;
}

async function handle(message) {
  if (message?.type === "atlas.bridge.hello.v1") return { ok: true, host: EXPECTED_HOST };
  if(message?.schema==="atlas.visible-chart.v1"){
    try{const chart=await saveChart(message);return {ok:true,chart:true,symbol:chart.symbol,capturedAt:chart.capturedAt};}
    catch(error){return {ok:false,error:error.message};}
  }
  try {
    const snapshot = message?.schema === "atlas.visible-quotes.v1"
      ? await saveQuoteSnapshot(message)
      : await saveSnapshot(message);
    return {
      ok: true,
      schema: snapshot.schema,
      capturedAt: snapshot.capturedAt,
      positions: snapshot.positions?.length || 0,
      quotes: snapshot.quotes?.length || 0
    };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Snapshot rejected" };
  }
}

let buffer = Buffer.alloc(0);
for await (const chunk of process.stdin) {
  buffer = Buffer.concat([buffer, chunk]);
  while (buffer.length >= 4) {
    const length = buffer.readUInt32LE(0);
    if (length > MAX_FRAME_BYTES) {
      process.stderr.write("Native message exceeded maximum size\n");
      process.exit(3);
    }
    if (buffer.length < length + 4) break;
    const bytes = buffer.subarray(4, length + 4);
    buffer = buffer.subarray(length + 4);
    try {
      const message = JSON.parse(bytes.toString("utf8"));
      send(await handle(message));
    } catch {
      send({ ok: false, error: "Invalid JSON native message" });
    }
  }
}
