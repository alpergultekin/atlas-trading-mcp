import { randomUUID } from "node:crypto";
import { readResearchFile, writeResearchFile } from "./research-schedule.mjs";
import { SYMBOL_PATTERN } from "./risk-policy.mjs";

export const BROWSER_ORDERS_FILE = "browser-orders.json";
export const BROWSER_ORDER_TTL_MS = 30_000;
export const BROWSER_ORDER_MODES = Object.freeze(["browser_dry_run", "browser_live"]);
export const BROWSER_ORDER_STATUSES = Object.freeze([
  "pending",
  "claimed",
  "dry_run_ok",
  "submitted",
  "filled",
  "rejected",
  "expired",
  "canceled"
]);
export const OPEN_BROWSER_STATUSES = Object.freeze(["pending", "claimed"]);
export const RESULT_BROWSER_STATUSES = Object.freeze(["dry_run_ok", "submitted", "filled", "rejected"]);

const MAX_ORDERS = 200;

function clip(value, max = 180) {
  return String(value || "").slice(0, max);
}

function nowIso(nowFn) {
  return new Date(nowFn()).toISOString();
}

export function createClientOrderId(nowFn = () => Date.now()) {
  return `bo_${nowFn().toString(36)}_${randomUUID().slice(0, 8)}`;
}

export function normalizeBrowserOrder(value = {}, { nowFn = () => Date.now(), ttlMs = BROWSER_ORDER_TTL_MS } = {}) {
  const source = value && typeof value === "object" ? value : {};
  const clientOrderId = clip(source.clientOrderId, 80);
  if (!clientOrderId) throw new Error("clientOrderId zorunludur");
  const mode = BROWSER_ORDER_MODES.includes(source.mode) ? source.mode : null;
  if (!mode) throw new Error("Tarayıcı emir kipi geçersiz");
  const symbol = String(source.symbol || "").trim().toUpperCase();
  if (!SYMBOL_PATTERN.test(symbol)) throw new Error("Geçersiz sembol");
  const side = source.side === "sell" ? "sell" : source.side === "buy" ? "buy" : null;
  if (!side) throw new Error("Emir yönü Al veya Sat olmalıdır");
  const notionalUsd = Number(source.notionalUsd);
  if (!Number.isFinite(notionalUsd) || notionalUsd <= 0) throw new Error("Emir tutarı pozitif olmalıdır");
  const quantity = Number(source.quantity);
  const expectedPrice = Number(source.expectedPrice);
  const maxSlippagePercent = Number(source.maxSlippagePercent);
  const createdAtMs = Number.isFinite(Date.parse(source.createdAt)) ? Date.parse(source.createdAt) : nowFn();
  const expiresAtMs = Number.isFinite(Date.parse(source.expiresAt)) ? Date.parse(source.expiresAt) : createdAtMs + ttlMs;
  const status = BROWSER_ORDER_STATUSES.includes(source.status) ? source.status : "pending";
  return {
    clientOrderId,
    sleeveId: clip(source.sleeveId || "sleeve-1", 40),
    mode,
    symbol,
    side,
    notionalUsd: Math.round(notionalUsd * 100) / 100,
    quantity: Number.isFinite(quantity) && quantity > 0 ? quantity : 0,
    expectedPrice: Number.isFinite(expectedPrice) && expectedPrice > 0 ? expectedPrice : null,
    maxSlippagePercent: Number.isFinite(maxSlippagePercent) && maxSlippagePercent > 0 ? maxSlippagePercent : 0.5,
    createdAt: new Date(createdAtMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    status,
    claimedAt: typeof source.claimedAt === "string" ? source.claimedAt : null,
    completedAt: typeof source.completedAt === "string" ? source.completedAt : null,
    reason: clip(source.reason, 220),
    neden: clip(source.neden || source.reason, 220),
    trace: Array.isArray(source.trace) ? source.trace.slice(0, 20).map(step => ({
      step: clip(step?.step || step?.name, 40),
      ok: step?.ok !== false,
      detail: clip(step?.detail, 180)
    })) : []
  };
}

export function createBrowserOrderQueue({
  reader = readResearchFile,
  writer = writeResearchFile,
  nowFn = () => Date.now(),
  ttlMs = BROWSER_ORDER_TTL_MS
} = {}) {
  let orders = [];
  let loaded = false;
  const claimedIds = new Set();

  async function persist() {
    await writer(BROWSER_ORDERS_FILE, {
      schema: "atlas.browser-orders.v1",
      orders: orders.slice(-MAX_ORDERS),
      updatedAt: nowIso(nowFn)
    });
  }

  async function load() {
    if (loaded) return;
    const saved = await reader(BROWSER_ORDERS_FILE, null);
    const list = Array.isArray(saved?.orders) ? saved.orders : [];
    orders = [];
    claimedIds.clear();
    for (const item of list.slice(-MAX_ORDERS)) {
      try {
        const order = normalizeBrowserOrder(item, { nowFn, ttlMs });
        orders.push(order);
        if (order.status !== "pending") claimedIds.add(order.clientOrderId);
      } catch {
        // Skip malformed historical rows rather than blocking the queue.
      }
    }
    loaded = true;
    expireStale();
  }

  function expireStale() {
    const now = nowFn();
    let changed = false;
    for (const order of orders) {
      if (!OPEN_BROWSER_STATUSES.includes(order.status)) continue;
      if (Date.parse(order.expiresAt) > now) continue;
      order.status = "expired";
      order.completedAt = nowIso(nowFn);
      order.reason = "Emir süresi doldu · 30 sn içinde işlenmedi";
      order.neden = order.reason;
      claimedIds.add(order.clientOrderId);
      changed = true;
    }
    return changed;
  }

  function find(clientOrderId) {
    return orders.find(item => item.clientOrderId === clientOrderId) || null;
  }

  return {
    ttlMs,
    async ready() { await load(); },
    snapshot() {
      expireStale();
      return orders.map(item => ({ ...item, trace: [...item.trace] }));
    },
    async list({ limit = 40 } = {}) {
      await load();
      if (expireStale()) await persist();
      return this.snapshot().slice(-Math.max(1, Math.min(limit, MAX_ORDERS))).reverse();
    },
    async enqueue(input = {}) {
      await load();
      expireStale();
      const clientOrderId = clip(input.clientOrderId, 80) || createClientOrderId(nowFn);
      const existing = find(clientOrderId);
      if (existing) {
        return { order: { ...existing }, duplicate: true };
      }
      const createdAt = nowIso(nowFn);
      const order = normalizeBrowserOrder({
        ...input,
        clientOrderId,
        createdAt,
        expiresAt: input.expiresAt || new Date(nowFn() + ttlMs).toISOString(),
        status: "pending"
      }, { nowFn, ttlMs });
      orders.push(order);
      if (orders.length > MAX_ORDERS) orders = orders.slice(-MAX_ORDERS);
      await persist();
      return { order: { ...order }, duplicate: false };
    },
    async claim() {
      await load();
      expireStale();
      const next = orders.find(item => item.status === "pending" && Date.parse(item.expiresAt) > nowFn());
      if (!next) {
        await persist();
        return null;
      }
      if (claimedIds.has(next.clientOrderId) || next.status !== "pending") {
        throw new Error("Bu clientOrderId daha önce alındı · ikinci kez çalıştırılamaz");
      }
      next.status = "claimed";
      next.claimedAt = nowIso(nowFn);
      claimedIds.add(next.clientOrderId);
      await persist();
      return { ...next, trace: [...next.trace] };
    },
    async report(clientOrderId, result = {}) {
      await load();
      expireStale();
      const order = find(clientOrderId);
      if (!order) throw new Error("Tarayıcı emri bulunamadı");
      if (order.status === "expired") throw new Error("Süresi dolmuş emir güncellenemez");
      if (order.status === "canceled") throw new Error("İptal edilen emir güncellenemez");
      if (!["claimed", "pending"].includes(order.status) && RESULT_BROWSER_STATUSES.includes(order.status)) {
        throw new Error("Bu clientOrderId daha önce sonuçlandı · ikinci kez çalıştırılamaz");
      }
      const status = RESULT_BROWSER_STATUSES.includes(result.status) ? result.status : null;
      if (!status) throw new Error("Emir sonucu dry_run_ok, submitted, filled veya rejected olmalıdır");
      if (order.mode === "browser_dry_run" && ["submitted", "filled"].includes(status)) {
        throw new Error("Dry-Run emri gönderildi olarak işaretlenemez");
      }
      order.status = status;
      order.completedAt = nowIso(nowFn);
      order.reason = clip(result.reason || result.neden, 220);
      order.neden = clip(result.neden || result.reason, 220);
      order.trace = Array.isArray(result.trace) ? result.trace.slice(0, 20).map(step => ({
        step: clip(step?.step || step?.name, 40),
        ok: step?.ok !== false,
        detail: clip(step?.detail, 180)
      })) : order.trace;
      claimedIds.add(order.clientOrderId);
      await persist();
      return { ...order, trace: [...order.trace] };
    },
    async cancelOpen(reason = "Kill Switch açık · bekleyen tarayıcı emirleri iptal edildi") {
      await load();
      expireStale();
      const canceled = [];
      for (const order of orders) {
        if (!OPEN_BROWSER_STATUSES.includes(order.status)) continue;
        order.status = "canceled";
        order.completedAt = nowIso(nowFn);
        order.reason = clip(reason, 220);
        order.neden = order.reason;
        claimedIds.add(order.clientOrderId);
        canceled.push(order.clientOrderId);
      }
      await persist();
      return canceled;
    },
    liveOrdersToday(day = new Date(nowFn()).toISOString().slice(0, 10)) {
      expireStale();
      return orders.filter(order => (
        order.mode === "browser_live"
        && String(order.createdAt).slice(0, 10) === day
        && !["canceled", "expired"].includes(order.status)
      )).length;
    }
  };
}
