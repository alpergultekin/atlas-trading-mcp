import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getQuoteSnapshotPath, getSnapshotPath } from "../../packages/core/storage-path.mjs";
import { evaluateSnapshotFreshness } from "../../packages/core/snapshot-status.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dashboard");
const port = Number(process.env.PORT || 4173);
const bind = "127.0.0.1";
const maxFreshMs = 30_000;
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8" };

function headers(response, contentType = "application/json; charset=utf-8") {
  response.setHeader("Content-Type", contentType);
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");
}

async function getSnapshot() {
  try {
    const file = getSnapshotPath();
    const raw = await fs.readFile(file, "utf8");
    const snapshot = JSON.parse(raw);
    if (snapshot?.schema !== "atlas.portfolio-snapshot.v1" || snapshot?.source !== "midas-atlas-visible-table" || !Array.isArray(snapshot.positions) || snapshot.positions.length > 300) {
      throw new Error("Invalid local snapshot");
    }
    for (const item of snapshot.positions) {
      if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(item?.symbol || "") || ![item.quantity, item.price, item.positionValue].every(Number.isFinite)) {
        throw new Error("Invalid local position");
      }
      if (item.currency != null && item.currency !== "USD" && item.currency !== "TRY") throw new Error("Invalid local currency");
    }
    return { ...evaluateSnapshotFreshness(snapshot, Date.now(), maxFreshMs), snapshot };
  } catch {
    return { connected: false, stale: false, ageMs: null, snapshot: null };
  }
}

async function getQuotes() {
  try {
    const raw = await fs.readFile(getQuoteSnapshotPath(), "utf8");
    const snapshot = JSON.parse(raw);
    if (snapshot?.schema !== "atlas.quote-snapshot.v1" || snapshot?.source !== "midas-atlas-visible-watchlist" || !Array.isArray(snapshot.quotes) || snapshot.quotes.length > 300) {
      throw new Error("Invalid local quote snapshot");
    }
    for (const item of snapshot.quotes) {
      if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(item?.symbol || "") || !Number.isFinite(item.price) || item.price <= 0) throw new Error("Invalid local quote");
      if (item.market != null && !["US", "BIST"].includes(item.market)) throw new Error("Invalid local market");
      if (item.currency != null && !["USD", "TRY"].includes(item.currency)) throw new Error("Invalid local quote currency");
      if (item.change != null && !Number.isFinite(item.change)) throw new Error("Invalid local quote change");
      if (item.changeUnit != null && !["value", "percent"].includes(item.changeUnit)) throw new Error("Invalid local quote change unit");
    }
    return { ...evaluateSnapshotFreshness(snapshot, Date.now(), maxFreshMs), snapshot };
  } catch {
    return { connected: false, stale: false, ageMs: null, snapshot: null };
  }
}

const server = http.createServer(async (request, response) => {
  headers(response);
  if (!request.url) { response.writeHead(400).end(); return; }
  const pathname = new URL(request.url, `http://${bind}:${port}`).pathname;
  if (request.method === "GET" && pathname === "/api/health") {
    response.writeHead(200).end(JSON.stringify({ ok: true, bind, source: "Midas Atlas visible page capture", execution: "disabled", watchlistQuotes: "visible-capture-enabled", sourceTimestamp: null }));
    return;
  }
  if (request.method === "GET" && pathname === "/api/atlas/snapshot") {
    response.writeHead(200).end(JSON.stringify(await getSnapshot()));
    return;
  }
  if (request.method === "GET" && pathname === "/api/atlas/quotes") {
    response.writeHead(200).end(JSON.stringify(await getQuotes()));
    return;
  }
  if (request.method === "GET" && ["/", "/index.html", "/app.js", "/watchlist.mjs", "/styles.css"].includes(pathname)) {
    const fileName = pathname === "/" ? "index.html" : pathname.slice(1);
    const filePath = path.join(root, fileName);
    try {
      const file = await fs.readFile(filePath);
      response.setHeader("Content-Type", types[path.extname(filePath)] || "application/octet-stream");
      response.writeHead(200).end(file);
    } catch {
      response.writeHead(404).end("Not found");
    }
    return;
  }
  response.writeHead(404).end(JSON.stringify({ error: "Not found" }));
});

server.listen(port, bind, () => {
  process.stdout.write(`Atlas Trading dashboard at http://${bind}:${port}\n`);
});

function shutdown() { server.close(() => process.exit(0)); }
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
