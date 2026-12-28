import { handleBotApi } from "../../packages/core/bot-api.mjs";
import { createBotService } from "../../packages/core/bot-service.mjs";
import { loadAlpacaQuotes } from "../../packages/core/alpaca-quotes.mjs";
import { mergeAtlasLiveQuotes } from "../../packages/core/atlas-live-quotes.mjs";
import { createAtlasPaperService } from "../../packages/core/atlas-paper-service.mjs";
import { createIntradayPaperService } from "../../packages/core/intraday-paper-service.mjs";
import { loadPremarket } from "../../packages/core/premarket-check.mjs";
import { createPaperParallelService } from "../../packages/core/paper-parallel.mjs";
import { createCryptoPaperService } from "../../packages/core/crypto/service.mjs";
import { createDailySwingService } from "../../packages/core/daily-swing-service.mjs";
import { createPaperStrategyService } from "../../packages/core/paper-strategy-service.mjs";
import { createMultiAssetPaperService } from "../../packages/core/multi-asset-orb-paper.mjs";
import { createResearchService } from "../../packages/core/research-service.mjs";
import { loadHistory } from "../../packages/core/market-history.mjs";
import { buildCandidateReport } from "../../packages/core/research-candidates.mjs";
import { loadMorningBrief } from "../../packages/core/nightly-research.mjs";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDataDirectory, getQuoteSnapshotPath, getSnapshotPath } from "../../packages/core/storage-path.mjs";
import { ATLAS_QUOTE_MAX_AGE_MS, evaluateSnapshotFreshness } from "../../packages/core/snapshot-status.mjs";
import { acquireServerLock, releaseServerLock } from "../../packages/core/server-lock.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dashboard");
const port = Number(process.env.PORT || 4173);
const bind = "127.0.0.1";
const maxFreshMs = ATLAS_QUOTE_MAX_AGE_MS;
const types = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8" };

function headers(response, contentType = "application/json; charset=utf-8") {
  response.setHeader("Content-Type", contentType);
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'");
}

function isAllowedLocalApiRequest(request) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  if (!hosts.includes(request.headers.host)) return false;
  if (["POST", "PUT", "PATCH", "DELETE"].includes(request.method)) {
    const origin = request.headers.origin;
    const dashboardOrigin = origin === `http://${request.headers.host}`;
    const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/.test(String(origin || ""));
    const atlasBridge = String(request.url || "").startsWith("/api/atlas/order-panel-schema")
      || String(request.url || "").startsWith("/api/atlas/orders");
    if (atlasBridge) return dashboardOrigin || extensionOrigin;
    if (!dashboardOrigin) return false;
  }
  return true;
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

async function getWatchlistQuotes() {
  try {
    const raw = await fs.readFile(getQuoteSnapshotPath(), "utf8");
    const snapshot = JSON.parse(raw);
    if (snapshot?.schema !== "atlas.quote-snapshot.v1" || !["midas-atlas-visible-watchlist", "midas-atlas-visible-quote-table"].includes(snapshot?.source) || !Array.isArray(snapshot.quotes) || snapshot.quotes.length > 300) {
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

async function getQuotes() {
  const [watchlist,archive]=await Promise.all([
    getWatchlistQuotes(),
    fs.readFile(path.join(getDataDirectory(),"atlas-chart-history.json"),"utf8").then(JSON.parse).catch(()=>[])
  ]);
  return mergeAtlasLiveQuotes(watchlist,archive);
}

const paperParallel=createPaperParallelService({enabledTimer:port===4173});
const intradayPaper=createIntradayPaperService({enabledTimer:port===4173});
const atlasPaper=createAtlasPaperService({enabledTimer:port===4173});
const dailySwing=createDailySwingService({enabledTimer:port===4173});
const paperStrategies=createPaperStrategyService({enabledTimer:port===4173});
const multiAssetPaper=createMultiAssetPaperService({enabledTimer:port===4173,loadVisibleQuotes:getWatchlistQuotes});
const cryptoPaper=createCryptoPaperService({enabledTimer:port===4173,sendDryRun:order=>bot.sendCryptoDryRun(order),loadDryRuns:()=>bot.cryptoDryRuns()});
const research = createResearchService({getSnapshot,getQuotes,scheduleEnabled:port===4173 && process.env.ATLAS_RESEARCH_SCHEDULER!=="off"});
const bot = createBotService({ enabledTimer: port === 4173, loadQuotes: getQuotes, loadPortfolio: getSnapshot, loadAlpaca: loadAlpacaQuotes });
async function readJson(request) {
  let body="";
  for await (const chunk of request) { body+=chunk; if(body.length>65536)throw Error("İstek çok büyük"); }
  return JSON.parse(body || "{}");
}

const services = [paperParallel, dailySwing, paperStrategies, research, atlasPaper, intradayPaper, multiAssetPaper, cryptoPaper];
let lockPath = null;
let shuttingDown = false;

const server = http.createServer(async (request, response) => {
  headers(response);
  if (!request.url) { response.writeHead(400).end(); return; }
  const url = new URL(request.url, `http://${bind}:${port}`);
  const { pathname } = url;
  if (pathname.startsWith("/api/") && !isAllowedLocalApiRequest(request)) {
    response.writeHead(403).end("{}");
    return;
  }
  if (await handleBotApi({ request, response, url, port, bot, readJson })) return;
  if(pathname.startsWith("/api/multi-asset-paper/")){
    try{
      const op=pathname.split("/").at(-1);let result;
      if(request.method==="GET"&&op==="status")result=await multiAssetPaper.status();
      else if(request.method==="POST"&&op==="configure")result=await multiAssetPaper.configure(await readJson(request));
      else if(request.method==="POST"&&op==="start")result=await multiAssetPaper.start(await readJson(request));
      else if(request.method==="POST"&&op==="stop")result=await multiAssetPaper.stopSession();
      else {response.writeHead(404).end("{}");return}
      response.writeHead(200).end(JSON.stringify(result));return;
    }catch(error){response.writeHead(400).end(JSON.stringify({error:String(error.message).slice(0,150)}));return}
  }
  if(pathname.startsWith("/api/crypto/")){
    try{
      const op=pathname.slice("/api/crypto/".length);let result;
      if(request.method==="GET"&&op==="status")result=await cryptoPaper.status();
      else if(request.method==="POST"&&op==="configure")result=await cryptoPaper.configure(await readJson(request));
      else if(request.method==="POST"&&op==="start")result=await cryptoPaper.start();
      else if(request.method==="POST"&&op==="stop")result=await cryptoPaper.stopSession();
      else if(request.method==="POST"&&op==="cycle")result=await cryptoPaper.cycle();
      else if(request.method==="POST"&&op==="reset")result=await cryptoPaper.reset();
      else if(request.method==="POST"&&op==="test-dry-run")result=await cryptoPaper.testDryRun(await readJson(request));
      else {response.writeHead(404).end("{}");return}
      response.writeHead(200).end(JSON.stringify(result));return;
    }catch(error){response.writeHead(400).end(JSON.stringify({error:String(error.message).slice(0,150)}));return}
  }
  if(pathname.startsWith("/api/atlas-paper/")){
    try{
      const op=pathname.split("/").at(-1);let result;
      if(request.method==="GET"&&op==="status")result=await atlasPaper.status();
      else if(request.method==="POST"&&op==="start")result=await atlasPaper.start(await readJson(request));
      else if(request.method==="POST"&&op==="stop")result=await atlasPaper.stopSession();
      else {response.writeHead(404).end("{}");return}
      response.writeHead(200).end(JSON.stringify(result));return;
    }catch(error){response.writeHead(400).end(JSON.stringify({error:String(error.message).slice(0,150)}));return}
  }
  if(pathname.startsWith("/api/intraday-paper/")){
    try{
      const op=pathname.split("/").at(-1);
      let result;
      if(request.method==="GET"&&op==="status")result=await intradayPaper.status();
      else if(request.method==="POST"&&op==="start")result=await intradayPaper.start(await readJson(request));
      else if(request.method==="POST"&&op==="stop")result=await intradayPaper.stopSession();
      else {response.writeHead(404).end("{}");return}
      response.writeHead(200).end(JSON.stringify(result));return;
    }catch(error){response.writeHead(400).end(JSON.stringify({error:String(error.message).slice(0,150)}));return}
  }
  if(pathname==="/api/soxl-premarket"){
    if(request.method!=="GET"){response.writeHead(403).end("{}");return}
    try{response.writeHead(200).end(JSON.stringify(await loadPremarket()));}
    catch(error){response.writeHead(502).end(JSON.stringify({error:String(error.message).slice(0,150)}));}
    return;
  }
  if(pathname.startsWith("/api/paper-parallel/")){
    try{
      const op=pathname.split("/").at(-1);
      let result;
      if(request.method==="GET"&&op==="status")result=await paperParallel.status();
      else if(request.method==="POST"&&op==="start")result=await paperParallel.start(await readJson(request));
      else if(request.method==="POST"&&op==="stop")result=await paperParallel.stopSession();
      else {response.writeHead(404).end("{}");return}
      response.writeHead(200).end(JSON.stringify(result));return;
    }catch(error){response.writeHead(400).end(JSON.stringify({error:String(error.message).slice(0,150)}));return}
  }
  if(pathname.startsWith("/api/daily-swing/")||pathname.startsWith("/api/paper-strategies/")){
    try{
      const daily=pathname.startsWith("/api/daily-swing/"),service=daily?dailySwing:paperStrategies;
      const operation=pathname.split("/").at(-1);
      if(request.method==="GET"&&operation==="status"){response.writeHead(200).end(JSON.stringify(await service.status()));return}
      if(request.method==="POST"){
        const body=await readJson(request);
        let result;
        if(operation==="configure")result=await service.configure(body);
        else if(daily&&operation==="analyze")result=await service.analyze(body.symbol,body.interval);
        else if(!daily&&operation==="compare")result=await service.compare(body);
        else throw Error("İşlem bulunamadı");
        response.writeHead(200).end(JSON.stringify(result));return;
      }
    }catch(error){response.writeHead(400).end(JSON.stringify({error:String(error.message).slice(0,150)}));return}
    response.writeHead(404).end("{}");return;
  }
  if (pathname.startsWith("/api/research/")) {
    try {
      if (request.method === "GET" && pathname === "/api/research/morning-brief") {
        response.writeHead(200).end(JSON.stringify(await loadMorningBrief()));
        return;
      }
      if(request.method==="GET" && pathname==="/api/research/status") {
        response.writeHead(200).end(JSON.stringify(await research.status()));return;
      }
      if(request.method==="GET" && pathname==="/api/research/candidates") {
        const extraSymbols = String(url.searchParams.get("symbols") || "").split(",").map(item => item.trim()).filter(Boolean);
        const quotes = await getQuotes();
        response.writeHead(200).end(JSON.stringify(await buildCandidateReport({ quotes, extraSymbols })));
        return;
      }
      if(request.method==="POST" && pathname==="/api/research/analyze") {
        const body=await readJson(request);
        const result=await research.single(String(body.symbol||"").trim().toUpperCase());
        response.writeHead(200).end(JSON.stringify(result));return;
      }
      if(request.method==="POST" && pathname==="/api/research/portfolio") {
        const started=await research.startPortfolio();
        response.writeHead(started?202:409).end(JSON.stringify({started}));return;
      }
      if(request.method==="POST" && pathname==="/api/research/schedule") {
        const body=await readJson(request);
        if(typeof body.enabled!=="boolean" || ![1,2].includes(body.frequency))throw Error("Geçersiz zamanlama");
        response.writeHead(200).end(JSON.stringify(await research.setSchedule(body)));return;
      }
    }catch(error){response.writeHead(400).end(JSON.stringify({error:String(error.message).slice(0,150)}));return;}
    response.writeHead(404).end("{}");return;
  }
  if (request.method === "GET" && pathname === "/api/market/history") {
    const pending = loadHistory(url.searchParams.get("symbol"), url.searchParams.get("market"));
    if (!pending) { response.writeHead(400).end("{}"); return; }
    const history = await pending;
    response.writeHead(history ? 200 : 503).end(JSON.stringify(history));
    return;
  }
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
  if (request.method === "GET" && ["/", "/index.html", "/app.js", "/research-ui.js", "/daily-swing-ui.js", "/crypto-ui.js", "/notifications.mjs", "/watchlist.mjs", "/paper-engine.mjs", "/council-engine.mjs", "/styles.css"].includes(pathname)) {
    const fileName = pathname === "/" ? "index.html" : pathname.slice(1);
    const packageModules = { "/paper-engine.mjs": "paper-engine.mjs", "/council-engine.mjs": "council-engine.mjs" };
    const filePath = packageModules[pathname]
      ? path.resolve(root, `../../packages/core/${packageModules[pathname]}`)
      : path.join(root, fileName);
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

async function shutdown(exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  bot.stopTimer();
  for (const service of services) service.stop();
  await new Promise(resolve => server.close(() => resolve()));
  await releaseServerLock(lockPath);
  process.exit(exitCode);
}

async function start() {
  try {
    lockPath = await acquireServerLock(getDataDirectory());
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  server.on("error", error => {
    process.stderr.write(`${error.message}\n`);
    shutdown(1);
  });
  server.listen(port, bind, () => {
    process.stdout.write(`Atlas Trading dashboard at http://${bind}:${port}\n`);
  });
}

process.on("SIGINT", () => { shutdown(0); });
process.on("SIGTERM", () => { shutdown(0); });
start();

