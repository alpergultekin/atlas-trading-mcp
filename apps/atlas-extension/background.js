const NATIVE_HOST = "com.alpergultekin.atlas_trading";
const ATLAS_ORIGIN = "https://atlas.getmidas.com";
const ATLAS_TAB_URL = "https://atlas.getmidas.com/*";
const LOCAL_API = "http://127.0.0.1:4173";
const ORDER_POLL_MS = 4000;
const MAX_ROWS = 300;
const CAPTURE_ALARM = "atlas-visible-quote-refresh";
const CAPTURE_POLL_MS = 15_000;
const NO_TABLE_GRACE_MS = 30_000;
const PROBE_COOLDOWN_MS = 10_000;
const SELECTOR_TOTAL = 7;
let nativePort = null;
let capturePollTimer = null;
let orderPollTimer = null;
let lastValidSnapshotAt = 0;
let orderBusy = false;
let probeInFlight = null;
let lastProbeTriggeredAt = 0;
let probeWaiter = null;

function rememberValidSnapshot() {
  lastValidSnapshotAt = Date.now();
}

function recentValidSnapshot() {
  return lastValidSnapshotAt > 0 && (Date.now() - lastValidSnapshotAt) < NO_TABLE_GRACE_MS;
}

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

function isAtlasTab(tab) {
  try { return new URL(tab?.url || "").origin === ATLAS_ORIGIN; } catch { return false; }
}

async function readCaptureState() {
  const stored = await chrome.storage.local.get(["captureActive", "captureTabIds"]);
  return {
    active: stored.captureActive === true,
    tabIds: Array.isArray(stored.captureTabIds) ? stored.captureTabIds.filter(id => Number.isInteger(id)) : []
  };
}

async function writeCaptureState({ active, tabIds }) {
  await chrome.storage.local.set({
    captureActive: active === true,
    captureTabIds: [...new Set((tabIds || []).filter(id => Number.isInteger(id)))]
  });
}

async function listAtlasTabs() {
  const tabs = await chrome.tabs.query({ url: ATLAS_TAB_URL });
  return tabs.filter(tab => Number.isInteger(tab.id) && isAtlasTab(tab));
}

async function ensureCaptureOnTab(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!isAtlasTab(tab)) throw new Error("Open an Atlas dashboard tab first");
  await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
  await chrome.tabs.sendMessage(tabId, { type: "atlas:begin-capture" });
}

async function requestSnapshot(tabId, { force = false } = {}) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: force ? "atlas:request-snapshot" : "atlas:begin-capture" });
    return true;
  } catch {
    try {
      await ensureCaptureOnTab(tabId);
      if (force) await chrome.tabs.sendMessage(tabId, { type: "atlas:request-snapshot" });
      return true;
    } catch {
      return false;
    }
  }
}

async function refreshOpenAtlasTabs({ force = true } = {}) {
  const state = await readCaptureState();
  if (!state.active) return;
  getNativePort();
  const openTabs = await listAtlasTabs();
  const openIds = openTabs.map(tab => tab.id);
  if (!openIds.length) {
    await writeCaptureState({ active: true, tabIds: [] });
    setStatus("no-table", "Atlas sekmesi kapandı veya görünür kotasyon durdu");
    return;
  }
  await writeCaptureState({ active: true, tabIds: openIds });
  await Promise.all(openIds.map(tabId => requestSnapshot(tabId, { force })));
}

function startCapturePolling() {
  if (capturePollTimer) return;
  capturePollTimer = setInterval(() => {
    refreshOpenAtlasTabs({ force: true }).catch(() => {});
  }, CAPTURE_POLL_MS);
}

function stopCapturePolling() {
  if (!capturePollTimer) return;
  clearInterval(capturePollTimer);
  capturePollTimer = null;
}

async function localApi(pathname, { method = "GET", body } = {}) {
  const response = await fetch(`${LOCAL_API}${pathname}`, {
    method,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error || `Yerel API ${response.status}`);
  return data;
}

const FILL_CHECK_INTERVAL_MS = 30_000;
const FILL_CHECK_QUICK_MS = 15 * 60_000;
const FILL_CHECK_SLOW_INTERVAL_MS = 5 * 60_000;
const fillCheckedAt = new Map();

// Several Atlas tabs may be open (chart and portfolio); orders belong to one with a chart or an order form.
async function atlasTabForOrders() {
  const tabs = await listAtlasTabs();
  for (const tab of tabs) {
    try {
      if ((await chrome.tabs.sendMessage(tab.id, { type: "atlas:has-order-form" }))?.ready) return tab;
    } catch {
      // A tab without the content script cannot take the order yet.
    }
  }
  return tabs[0] || null;
}

function newYorkTime(ms) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(ms));
  const value = type => parts.find(part => part.type === type)?.value;
  return { date: `${value("year")}-${value("month")}-${value("day")}`, hour: Number(value("hour")) };
}

// A limit order can fill hours later: look often at first, then slowly until extended hours end (20:00 New York).
// Opening the notification panel covers the page, hence the slower pace.
function fillCheckDue(order, now) {
  const created = Date.parse(order.createdAt);
  const quick = now - created < FILL_CHECK_QUICK_MS;
  const today = newYorkTime(now);
  if (!quick && !(today.date === newYorkTime(created).date && today.hour < 20)) return false;
  return now - (fillCheckedAt.get(order.clientOrderId) || 0) >= (quick ? FILL_CHECK_INTERVAL_MS : FILL_CHECK_SLOW_INTERVAL_MS);
}

async function checkPendingFill(tabId, orders) {
  const now = Date.now();
  const order = (orders || []).find(item => item.mode === "browser_live" && item.status === "submitted" && item.limitPrice
    && !item.notifiedAt && fillCheckDue(item, now));
  if (!order) return false;
  fillCheckedAt.set(order.clientOrderId, now);
  await sendToAtlasTab(tabId, { type: "atlas:check-fill", order: { clientOrderId: order.clientOrderId, symbol: order.symbol } });
  return true;
}

function isMissingReceiver(error) {
  const message = String(error?.message || chrome.runtime?.lastError?.message || error || "");
  return /Receiving end does not exist/i.test(message);
}

async function sendToAtlasTab(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    if (!isMissingReceiver(error)) throw error;
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
    return chrome.tabs.sendMessage(tabId, message);
  }
}

async function clearProbeRequested() {
  try {
    await localApi("/api/atlas/order-panel-schema", { method: "POST", body: { probeRequested: false } });
  } catch {
    // Keep the next poll from spinning if the local API is briefly unavailable.
  }
}

function waitForProbePersist(timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (probeWaiter) probeWaiter = null;
      reject(new Error("Al/Sat paneli tarama sonucu kaydedilemedi"));
    }, timeoutMs);
    probeWaiter = {
      resolve(value) {
        clearTimeout(timer);
        probeWaiter = null;
        resolve(value);
      },
      reject(error) {
        clearTimeout(timer);
        probeWaiter = null;
        reject(error);
      }
    };
  });
}

function probeSummary(schema) {
  const detectedCount = Number(schema?.detectedCount);
  return {
    ok: true,
    detectedCount: Number.isFinite(detectedCount) ? detectedCount : 0,
    selectorTotal: SELECTOR_TOTAL,
    schema
  };
}

async function persistProbeReport(report) {
  return localApi("/api/atlas/order-panel-schema", {
    method: "POST",
    body: { ...report, probeRequested: false }
  });
}

async function probeOrderPanel(tabId, { force = false } = {}) {
  if (probeInFlight) return probeInFlight;
  const now = Date.now();
  if (!force && lastProbeTriggeredAt && now - lastProbeTriggeredAt < PROBE_COOLDOWN_MS) {
    const schema = await localApi("/api/atlas/order-panel-schema").catch(() => null);
    return probeSummary(schema);
  }
  lastProbeTriggeredAt = now;
  probeInFlight = (async () => {
    try {
      const tab = tabId ? await chrome.tabs.get(tabId) : await atlasTabForOrders();
      if (!tab?.id || !isAtlasTab(tab)) throw new Error("Al/Sat paneli için Atlas sekmesi açık olmalı");
      const pending = waitForProbePersist();
      pending.catch(() => {});
      const response = await sendToAtlasTab(tab.id, { type: "atlas:probe-order-panel" });
      if (response?.ok === false) throw new Error(response.error || "Al/Sat paneli taranamadı");
      if (response?.report) {
        const saved = await persistProbeReport(response.report);
        probeWaiter?.resolve(saved);
        return probeSummary(saved);
      }
      const saved = await pending;
      return probeSummary(saved);
    } catch (error) {
      probeWaiter?.reject(error);
      await clearProbeRequested();
      throw error;
    } finally {
      probeInFlight = null;
    }
  })();
  return probeInFlight;
}

async function pollBrowserOrders() {
  const state = await readCaptureState();
  if (!state.active || orderBusy) return;
  const tab = await atlasTabForOrders();
  if (!tab?.id) return;
  orderBusy = true;
  try {
    const schema = await localApi("/api/atlas/order-panel-schema");
    if (schema?.probeRequested) {
      try {
        await probeOrderPanel(tab.id);
      } catch {
        await clearProbeRequested();
      }
    }
    const listed = await localApi("/api/atlas/orders");
    // One action per poll, so reading notifications never overlaps an order being placed.
    if (await checkPendingFill(tab.id, listed?.orders)) return;
    const claimed = await localApi("/api/atlas/orders/claim", { method: "POST", body: {} });
    if (!claimed?.order) return;
    await sendToAtlasTab(tab.id, {
      type: "atlas:execute-order",
      order: claimed.order,
      schema: claimed.schema || schema
    });
  } catch {
    // Fail closed: a missed poll never submits an order by itself.
  } finally {
    orderBusy = false;
  }
}

function startOrderPolling() {
  if (orderPollTimer) return;
  orderPollTimer = setInterval(() => {
    pollBrowserOrders().catch(() => {});
  }, ORDER_POLL_MS);
}

function stopOrderPolling() {
  if (!orderPollTimer) return;
  clearInterval(orderPollTimer);
  orderPollTimer = null;
}

async function armCaptureLoop() {
  startCapturePolling();
  startOrderPolling();
  await chrome.alarms.create(CAPTURE_ALARM, { periodInMinutes: 0.5 });
}

async function disarmCaptureLoop() {
  stopCapturePolling();
  stopOrderPolling();
  await chrome.alarms.clear(CAPTURE_ALARM);
}

async function startCapture(preferredTabId) {
  const tabs = await listAtlasTabs();
  const preferred = tabs.find(tab => tab.id === preferredTabId) || tabs[0];
  if (!preferred?.id) throw new Error("Open an Atlas dashboard tab first");
  setStatus("connecting", "Waiting for a visible Atlas positions table or watchlist module");
  getNativePort();
  await writeCaptureState({ active: true, tabIds: tabs.map(tab => tab.id) });
  await armCaptureLoop();
  for (const tab of tabs) {
    await ensureCaptureOnTab(tab.id);
  }
}

async function stopCapture() {
  const tabs = await listAtlasTabs().catch(() => []);
  const state = await readCaptureState();
  const tabIds = [...new Set([...state.tabIds, ...tabs.map(tab => tab.id)])];
  await Promise.all(tabIds.map(tabId => chrome.tabs.sendMessage(tabId, { type: "atlas:end-capture" }).catch(() => {})));
  await writeCaptureState({ active: false, tabIds: [] });
  await disarmCaptureLoop();
  disconnectNative();
  setStatus("stopped", "Capture stopped by user");
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === "atlas:start") {
    (async () => {
      await startCapture(message.tabId);
      sendResponse({ ok: true });
    })().catch(error => {
      disconnectNative();
      setStatus("error", error?.message || "Could not start Atlas connection");
      sendResponse({ ok: false, error: error?.message || "Could not start Atlas connection" });
    });
    return true;
  }

  if (message?.type === "atlas:probe-order-panel") {
    (async () => {
      const result = await probeOrderPanel(message.tabId, { force: true });
      sendResponse(result);
    })().catch(error => {
      sendResponse({ ok: false, error: error?.message || "Al/Sat paneli taranamadı" });
    });
    return true;
  }

  if (message?.type === "atlas:order-panel-probe") {
    let senderOrigin = "";
    try { senderOrigin = new URL(sender.url || "").origin; } catch {}
    if (senderOrigin !== ATLAS_ORIGIN) {
      sendResponse({ ok: false, error: "Untrusted message sender" });
      return false;
    }
    (async () => {
      const saved = await persistProbeReport(message.payload);
      probeWaiter?.resolve(saved);
      sendResponse({ ok: true, detectedCount: saved.detectedCount, selectorTotal: SELECTOR_TOTAL });
    })().catch(async error => {
      await clearProbeRequested();
      probeWaiter?.reject(error);
      sendResponse({ ok: false, error: error?.message || "Kalibrasyon kaydedilemedi" });
    });
    return true;
  }

  if (message?.type === "atlas:order-result") {
    let senderOrigin = "";
    try { senderOrigin = new URL(sender.url || "").origin; } catch {}
    if (senderOrigin !== ATLAS_ORIGIN) {
      sendResponse({ ok: false, error: "Untrusted message sender" });
      return false;
    }
    (async () => {
      await localApi(`/api/atlas/orders/${encodeURIComponent(message.clientOrderId)}/result`, {
        method: "POST",
        body: message.result || {}
      });
      sendResponse({ ok: true });
    })().catch(error => {
      sendResponse({ ok: false, error: error?.message || "Emir sonucu yazılamadı" });
    });
    return true;
  }

  if (message?.type === "atlas:fill-notifications") {
    let senderOrigin = "";
    try { senderOrigin = new URL(sender.url || "").origin; } catch {}
    if (senderOrigin !== ATLAS_ORIGIN) {
      sendResponse({ ok: false, error: "Untrusted message sender" });
      return false;
    }
    localApi(`/api/atlas/orders/${encodeURIComponent(message.clientOrderId)}/notifications`, { method: "POST", body: { texts: message.texts } })
      .then(() => sendResponse({ ok: true }))
      .catch(error => sendResponse({ ok: false, error: error?.message || "Bildirim yazılamadı" }));
    return true;
  }

  if (message?.type === "atlas:stop") {
    (async () => {
      await stopCapture();
      sendResponse({ ok: true });
    })().catch(error => {
      sendResponse({ ok: false, error: error?.message || "Could not stop Atlas connection" });
    });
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
      rememberValidSnapshot();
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
      if (!recentValidSnapshot()) {
        setStatus("no-table", "Open visible Atlas positions or add instruments to its watchlist module");
      }
    }
    return false;
  }
  return false;
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm?.name !== CAPTURE_ALARM) return;
  refreshOpenAtlasTabs({ force: true }).catch(() => {});
});

chrome.tabs.onRemoved.addListener(() => {
  refreshOpenAtlasTabs({ force: true }).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !isAtlasTab(tab)) return;
  readCaptureState().then(state => {
    if (!state.active) return;
    if (state.tabIds.includes(tabId)) {
      return requestSnapshot(tabId, { force: true });
    }
    return ensureCaptureOnTab(tabId);
  }).catch(() => {});
});

chrome.runtime.onInstalled.addListener(() => setStatus("idle", "Capture starts only after your action"));

chrome.runtime.onStartup.addListener(() => {
  readCaptureState().then(state => {
    if (!state.active) return;
    return armCaptureLoop().then(() => refreshOpenAtlasTabs({ force: true }));
  }).catch(() => {});
});

readCaptureState().then(state => {
  if (!state.active) return;
  return armCaptureLoop().then(() => refreshOpenAtlasTabs({ force: true }));
}).catch(() => {});
