const NATIVE_HOST = "com.alpergultekin.atlas_trading";
const ATLAS_ORIGIN = "https://atlas.getmidas.com";
const MAX_ROWS = 300;
let nativePort = null;

function setStatus(status, detail = "") {
  chrome.storage.local.set({ bridgeStatus: { status, detail, updatedAt: new Date().toISOString() } });
}

function validatePayload(payload) {
  if(payload?.schema==="atlas.visible-chart.v1"){
    const keys=["schema","pageOrigin","capturedAt","symbol","interval","currency","price","open","high","low","close","volume"];
    if(Object.keys(payload).sort().join(",")!==keys.sort().join(",")||payload.pageOrigin!==ATLAS_ORIGIN||
      !/^[A-Z][A-Z0-9.-]{0,11}$/.test(payload.symbol||"")||payload.interval!=="5m"||payload.currency!=="USD"||
      !Number.isFinite(Date.parse(payload.capturedAt))||
      ["price","open","high","low","close","volume"].some(k=>typeof payload[k]!=="string"||payload[k].length>64))
      return "Invalid visible chart";
    return null;
  }
  if (!payload || !["atlas.visible-table.v1", "atlas.visible-quotes.v1"].includes(payload.schema)) return "Unsupported snapshot schema";
  const expectedKeys = ["schema", "pageOrigin", "capturedAt", "headers", "rows"];
  if (Object.keys(payload).sort().join(",") !== expectedKeys.sort().join(",")) return "Unexpected snapshot fields";
  if (payload.pageOrigin !== ATLAS_ORIGIN) return "Snapshot origin is not Atlas";
  if (!Array.isArray(payload.headers) || payload.headers.length > 24 || (payload.schema === "atlas.visible-quotes.v1" && payload.headers.length < 2)) return "Invalid table headers";
  if (!Array.isArray(payload.rows) || payload.rows.length > MAX_ROWS) return "Invalid table rows";
  if (payload.headers.some(cell => typeof cell !== "string" || cell.length > 128)) return "Invalid table header";
  const cells = payload.rows.reduce((count, row) => count + (Array.isArray(row) ? row.length : 0), 0);
  if (cells > MAX_ROWS * 24) return "Snapshot exceeds cell limit";
  for (const row of payload.rows) {
    if (!Array.isArray(row) || row.length > 24 || row.some(cell => typeof cell !== "string" || cell.length > 128)) {
      return "Invalid table cell";
    }
  }
  return null;
}

function disconnectNative() {
  if (!nativePort) return;
  try { nativePort.disconnect(); } catch {}
  nativePort = null;
}

function getNativePort() {
  if (nativePort) return nativePort;
  nativePort = chrome.runtime.connectNative(NATIVE_HOST);
  nativePort.onMessage.addListener(response => {
    if (response?.ok) setStatus("connected", response.chart ? "Visible Atlas chart received locally" : response.quotes ? "Visible Atlas quotes received locally" : "Visible Atlas positions received locally");
    else setStatus("error", response?.error || "Local host rejected snapshot");
  });
  nativePort.onDisconnect.addListener(() => {
    const message = chrome.runtime.lastError?.message || "Native host disconnected";
    nativePort = null;
    setStatus("disconnected", message);
  });
  return nativePort;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "atlas:start") {
    (async () => {
      const tab = await chrome.tabs.get(message.tabId);
      const url = new URL(tab.url || "");
      if (url.origin !== ATLAS_ORIGIN) throw new Error("Open an Atlas dashboard tab first");
      setStatus("connecting", "Waiting for a visible Atlas positions table or watchlist module");
      getNativePort();
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] });
      await chrome.tabs.sendMessage(tab.id, { type: "atlas:begin-capture" });
      sendResponse({ ok: true });
    })().catch(error => {
      disconnectNative();
      setStatus("error", error?.message || "Could not start Atlas connection");
      sendResponse({ ok: false, error: error?.message || "Could not start Atlas connection" });
    });
    return true;
  }

  if (message?.type === "atlas:stop") {
    (async () => {
      const tab = await chrome.tabs.get(message.tabId).catch(() => null);
      if (tab) await chrome.tabs.sendMessage(tab.id, { type: "atlas:end-capture" }).catch(() => {});
      disconnectNative();
      setStatus("stopped", "Capture stopped by user");
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message?.type === "atlas:visible-snapshot") {
    let senderOrigin = "";
    try { senderOrigin = new URL(sender.url || "").origin; } catch {}
    if (senderOrigin !== ATLAS_ORIGIN) {
      sendResponse({ ok: false, error: "Untrusted message sender" });
      return false;
    }
    const invalid = validatePayload(message.payload);
    if (invalid) {
      setStatus("error", invalid);
      sendResponse({ ok: false, error: invalid });
      return false;
    }
    try {
      getNativePort().postMessage(message.payload);
      sendResponse({ ok: true });
    } catch (error) {
      setStatus("error", error?.message || "Local host unavailable");
      sendResponse({ ok: false, error: error?.message || "Local host unavailable" });
    }
    return false;
  }

  if (message?.type === "atlas:bridge-status") {
    let senderOrigin = "";
    try { senderOrigin = new URL(sender.url || "").origin; } catch {}
    if (senderOrigin === ATLAS_ORIGIN && message.status === "no-table") {
      setStatus("no-table", "Open visible Atlas positions or add instruments to its watchlist module");
    }
    return false;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(() => setStatus("idle", "Capture starts only after your action"));
