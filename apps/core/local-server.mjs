import { handleBotApi } from "../../packages/core/bot-api.mjs";
import { createBotService } from "../../packages/core/bot-service.mjs";
import { mergeAtlasLiveQuotes } from "../../packages/core/atlas-live-quotes.mjs";
import { createAtlasPaperService } from "../../packages/core/atlas-paper-service.mjs";
import { createIntradayPaperService } from "../../packages/core/intraday-paper-service.mjs";
import { loadPremarket } from "../../packages/core/premarket-check.mjs";
import { createPaperParallelService } from "../../packages/core/paper-parallel.mjs";
import { createDailySwingService } from "../../packages/core/daily-swing-service.mjs";
import { createPaperStrategyService } from "../../packages/core/paper-strategy-service.mjs";
import { createMultiAssetPaperService } from "../../packages/core/multi-asset-orb-paper.mjs";
import { createResearchService } from "../../packages/core/research-service.mjs";
import { analyzeMarketHistory, configuredProviders, configuredGeminiProvider, configuredOptionalProviders, readOpenRouterKey } from "../../packages/core/council-service.mjs";
import { loadHistory } from "../../packages/core/market-history.mjs";
import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDataDirectory, getQuoteSnapshotPath, getSnapshotPath } from "../../packages/core/storage-path.mjs";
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
const research = createResearchService({getSnapshot,getQuotes,scheduleEnabled:port===4173 && process.env.ATLAS_RESEARCH_SCHEDULER!=="off"});
const bot = createBotService({ enabledTimer: port === 4173, loadQuotes: getQuotes });
async function readJson(request) {
  let body="";
  for await (const chunk of request) { body+=chunk; if(body.length>8192)throw Error("İstek çok büyük"); }
  return JSON.parse(body || "{}");
}
let councilRunning = false;
const server = http.createServer(async (request, response) => {
  headers(response);
  if (!request.url) { response.writeHead(400).end(); return; }
  const url = new URL(request.url, `http://${bind}:${port}`);
  const { pathname } = url;
  if (await handleBotApi({ request, response, url, port, bot, readJson })) return;
  if(pathname.startsWith("/api/multi-asset-paper/")){
    const hosts=[`127.0.0.1:${port}`,`localhost:${port}`];
    if(!hosts.includes(request.headers.host)||(request.method==="POST"&&request.headers.origin!==`http://${request.headers.host}`)){
      response.writeHead(403).end("{}");return;
    }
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
  if(pathname.startsWith("/api/atlas-paper/")){
    const hosts=[`127.0.0.1:${port}`,`localhost:${port}`];
    if(!hosts.includes(request.headers.host)||(request.method==="POST"&&request.headers.origin!==`http://${request.headers.host}`)){
      response.writeHead(403).end("{}");return;
    }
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
    const hosts=[`127.0.0.1:${port}`,`localhost:${port}`];
    if(!hosts.includes(request.headers.host)||(request.method==="POST"&&request.headers.origin!==`http://${request.headers.host}`)){
      response.writeHead(403).end("{}");return;
    }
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
    const hosts=[`127.0.0.1:${port}`,`localhost:${port}`];
    if(request.method!=="GET"||!hosts.includes(request.headers.host)){response.writeHead(403).end("{}");return}
    try{response.writeHead(200).end(JSON.stringify(await loadPremarket()));}
    catch(error){response.writeHead(502).end(JSON.stringify({error:String(error.message).slice(0,150)}));}
    return;
  }
  if(pathname.startsWith("/api/paper-parallel/")){
    const hosts=[`127.0.0.1:${port}`,`localhost:${port}`];
    if(!hosts.includes(request.headers.host)||(request.method==="POST"&&request.headers.origin!==`http://${request.headers.host}`)){
      response.writeHead(403).end("{}");return;
    }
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
    const hosts=[`127.0.0.1:${port}`,`localhost:${port}`];
    if(!hosts.includes(request.headers.host)||(request.method==="POST"&&request.headers.origin!==`http://${request.headers.host}`)){
      response.writeHead(403).end("{}");return;
    }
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
    const localHosts=[`127.0.0.1:${port}`,`localhost:${port}`];
    if(!localHosts.includes(request.headers.host) || (request.method==="POST" && request.headers.origin!==`http://${request.headers.host}`)) {
      response.writeHead(403).end("{}");return;
    }
    try {
      if(request.method==="GET" && pathname==="/api/research/status") {
        response.writeHead(200).end(JSON.stringify(await research.status()));return;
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
  if (request.method === "POST" && pathname === "/api/council") {
    if (request.headers.origin !== `http://${request.headers.host}` || ![`127.0.0.1:${port}`, `localhost:${port}`].includes(request.headers.host)) {
      response.writeHead(403).end("{}");
      return;
    }
    if (councilRunning) { response.writeHead(429).end("{}"); return; }
    councilRunning = true;
    try {
      const [openRouterKey, gemini, optional] = await Promise.all([
        readOpenRouterKey(), configuredGeminiProvider(), configuredOptionalProviders()
      ]);
      const openRouter = configuredProviders({ OPENROUTER_API_KEY: openRouterKey });
      const providers = [gemini, ...openRouter, ...optional].filter(Boolean);
      if (new Set(providers.map(provider => provider.providerId)).size < 2) {
        response.writeHead(200).end(JSON.stringify({ status: "unconfigured", action: "HOLD" }));
        return;
      }
      const symbol = url.searchParams.get("symbol");
      const history = await loadHistory(symbol, "US");
      if (!history) { response.writeHead(503).end("{}"); return; }
      const result = await analyzeMarketHistory({ symbol, history, providers });
      response.writeHead(200).end(JSON.stringify(result));
    } catch {
      response.writeHead(502).end("{}");
    } finally {
      councilRunning = false;
    }
    return;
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
  if (request.method === "GET" && ["/", "/index.html", "/app.js", "/research-ui.js", "/daily-swing-ui.js", "/notifications.mjs", "/watchlist.mjs", "/paper-engine.mjs", "/council-engine.mjs", "/styles.css"].includes(pathname)) {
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

server.listen(port, bind, () => {
  process.stdout.write(`Atlas Trading dashboard at http://${bind}:${port}\n`);
});

function shutdown() { bot.stopTimer(); paperParallel.stop(); dailySwing.stop(); paperStrategies.stop(); research.stop(); server.close(() => process.exit(0)); }
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
