import { randomUUID } from "node:crypto";
import { readResearchFile, writeResearchFile } from "./research-schedule.mjs";
import { SYMBOL_PATTERN } from "./risk-policy.mjs";

export const BROWSER_ORDERS_FILE = "browser-orders.json";
export const BROWSER_ORDER_TTL_MS = 30_000;
// Reading a coin's pairs takes longer than a stock form.
export const CRYPTO_CLAIM_TTL_MS = 60_000;
export const BROWSER_ORDER_MODES = Object.freeze(["browser_dry_run", "browser_live"]);
// Tickers overlap: BTC is a coin and also a US-listed fund.
export const ASSET_CLASSES = Object.freeze(["stock", "crypto"]);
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
export const UNKNOWN_RESULT_REASON = "Sonuç bilinmiyor · Atlas'ta emri kontrol edip onaylayın";

// A live order stays unresolved until the ledger reflects it or it is known not to have happened.
export function isUnresolvedLiveOrder(order) {
  if (order?.mode !== "browser_live") return false;
  if (["pending", "claimed", "submitted"].includes(order.status)) return true;
  return order.status === "filled" && !order.appliedAt;
}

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
  const assetClass = source.assetClass ?? "stock";
  if (!ASSET_CLASSES.includes(assetClass)) throw new Error("Emrin varlık türü geçersiz");
  if (assetClass === "crypto" && mode === "browser_live") throw new Error("Kripto için canlı emir kapalı");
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
    assetClass,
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
    intent: source.intent && typeof source.intent === "object" ? {
      stop: Number.isFinite(source.intent.stop) ? source.intent.stop : null,
      target: Number.isFinite(source.intent.target) ? source.intent.target : null,
      reason: clip(source.intent.reason, 180)
    } : null,
    baseline: Number.isFinite(source.baseline?.quantity) ? {
      quantity: source.baseline.quantity,
      count: Number(source.baseline.count) || 0,
      capturedAt: clip(source.baseline.capturedAt, 40)
    } : null,
    filledQuantity: Number(source.filledQuantity) > 0 ? Number(source.filledQuantity) : null,
    notifiedAt: typeof source.notifiedAt === "string" ? source.notifiedAt : null,
    limitPrice: Number(source.limitPrice) > 0 ? Number(source.limitPrice) : null,
    appliedAt: typeof source.appliedAt === "string" ? source.appliedAt : null,
    // Set on bot Dry-Run orders, which enter the sleeve ledger only once the form was really filled.
    bookOnResult: source.bookOnResult === true,
    awaitingReport: source.awaitingReport === true,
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
      orders: newest(MAX_ORDERS),
      updatedAt: nowIso(nowFn)
    });
  }

  async function load() {
    if (loaded) return;
    const saved = await reader(BROWSER_ORDERS_FILE, null);
    const list = Array.isArray(saved?.orders) ? saved.orders : [];
    orders = [];
    claimedIds.clear();
    for (const item of list) {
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

  function markUnknown(order) {
    order.status = "submitted";
    order.awaitingReport = true;
    order.completedAt = nowIso(nowFn);
    order.reason = UNKNOWN_RESULT_REASON;
    order.neden = UNKNOWN_RESULT_REASON;
  }

  function expireStale() {
    const now = nowFn();
    let changed = false;
    for (const order of orders) {
      if (!OPEN_BROWSER_STATUSES.includes(order.status)) continue;
      const liveClaimed = order.mode === "browser_live" && order.status === "claimed";
      // A claimed live order may already have been clicked, so give it a full window after the claim.
      const deadline = liveClaimed
        ? Math.max(Date.parse(order.expiresAt), Date.parse(order.claimedAt) + ttlMs)
        : Date.parse(order.expiresAt);
      if (deadline > now) continue;
      if (liveClaimed) {
        markUnknown(order);
      } else {
        order.status = "expired";
        order.completedAt = nowIso(nowFn);
        order.reason = "Emir süresi doldu · 30 sn içinde işlenmedi";
        order.neden = order.reason;
      }
      claimedIds.add(order.clientOrderId);
      changed = true;
    }
    return changed;
  }

  // Unresolved live orders must never be trimmed or hidden by newer rows.
  function newest(limit) {
    return orders.filter((order, index) => index >= orders.length - limit || isUnresolvedLiveOrder(order));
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
      return this.recent(limit);
    },
    recent(limit) {
      expireStale();
      return newest(Math.max(1, Math.min(limit, MAX_ORDERS))).map(item => ({ ...item, trace: [...item.trace] })).reverse();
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
      if (orders.length > MAX_ORDERS) orders = newest(MAX_ORDERS);
      await persist();
      return { order: { ...order }, duplicate: false };
    },
    async claim() {
      await load();
      expireStale();
      // All orders share one Atlas screen: a crypto Dry-Run waits for any running order and any stock order goes first.
      const claimed = orders.filter(item => item.status === "claimed");
      const waiting = claimed.some(item => item.assetClass === "crypto") ? []
        : orders.filter(item => item.status === "pending" && Date.parse(item.expiresAt) > nowFn());
      const next = waiting.find(item => item.assetClass !== "crypto") || (claimed.length ? null : waiting[0]);
      if (!next) {
        await persist();
        return null;
      }
      if (claimedIds.has(next.clientOrderId) || next.status !== "pending") {
        throw new Error("Bu clientOrderId daha önce alındı · ikinci kez çalıştırılamaz");
      }
      next.status = "claimed";
      next.claimedAt = nowIso(nowFn);
      if (next.assetClass === "crypto") next.expiresAt = new Date(nowFn() + CRYPTO_CLAIM_TTL_MS).toISOString();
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
      if (!["claimed", "pending"].includes(order.status) && !order.awaitingReport && RESULT_BROWSER_STATUSES.includes(order.status)) {
        throw new Error("Bu clientOrderId daha önce sonuçlandı · ikinci kez çalıştırılamaz");
      }
      const status = RESULT_BROWSER_STATUSES.includes(result.status) ? result.status : null;
      if (!status) throw new Error("Emir sonucu dry_run_ok, submitted, filled veya rejected olmalıdır");
      if (order.mode === "browser_dry_run" && ["submitted", "filled"].includes(status)) {
        throw new Error("Dry-Run emri gönderildi olarak işaretlenemez");
      }
      order.status = status;
      order.awaitingReport = false;
      if (Number(result.limitPrice) > 0) order.limitPrice = Number(result.limitPrice);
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
        if (order.mode === "browser_live" && order.status === "claimed") {
          markUnknown(order);
          claimedIds.add(order.clientOrderId);
          continue;
        }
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
    async resolve(clientOrderId, outcome) {
      await load();
      expireStale();
      const order = find(clientOrderId);
      if (!order) throw new Error("Tarayıcı emri bulunamadı");
      if (order.mode !== "browser_live" || order.status !== "submitted") {
        throw new Error("Yalnızca sonucu belirsiz canlı emir elle sonuçlandırılabilir");
      }
      if (!["filled", "not_filled"].includes(outcome)) throw new Error("Sonuç filled veya not_filled olmalıdır");
      order.status = outcome === "filled" ? "filled" : "rejected";
      order.awaitingReport = false;
      order.completedAt = nowIso(nowFn);
      order.reason = outcome === "filled" ? "Kullanıcı onayı · emir gerçekleşti" : "Kullanıcı onayı · emir gerçekleşmedi";
      order.neden = order.reason;
      await persist();
      return { ...order, trace: [...order.trace] };
    },
    // A live order counts as filled only when both the portfolio and the Atlas notification show it.
    async noteEvidence(clientOrderId, { quantity, notified } = {}) {
      const order = find(clientOrderId);
      if (order?.mode !== "browser_live" || order.status !== "submitted") return false;
      const newQuantity = quantity > 0 && !order.filledQuantity;
      const newNotice = notified === true && !order.notifiedAt;
      if (!newQuantity && !newNotice) return false;
      if (newQuantity) order.filledQuantity = quantity;
      if (newNotice) order.notifiedAt = nowIso(nowFn);
      if (order.filledQuantity && order.notifiedAt) {
        order.status = "filled";
        order.awaitingReport = false;
        order.completedAt = nowIso(nowFn);
        order.reason = "Atlas portföyü ve bildirimi emri doğruladı";
      } else {
        order.reason = order.notifiedAt
          ? "Bildirim geldi · portföy teyidi bekleniyor"
          : "Portföyde görüldü · bildirim teyidi bekleniyor";
      }
      order.neden = order.reason;
      await persist();
      return order.status === "filled";
    },
    unresolvedLive(sleeveId) {
      expireStale();
      return orders.filter(order => isUnresolvedLiveOrder(order) && (!sleeveId || order.sleeveId === sleeveId));
    },
    unappliedFills() {
      return orders.filter(order => !order.appliedAt && (
        (order.mode === "browser_live" && order.status === "filled") ||
        (order.mode === "browser_dry_run" && order.status === "dry_run_ok" && order.bookOnResult)
      )).map(order => ({ ...order }));
    },
    inFlightDryRun(sleeveId) {
      expireStale();
      return orders.find(order => order.sleeveId === sleeveId && order.bookOnResult
        && (order.status === "pending" || order.status === "claimed")) || null;
    },
    recentlyRejected(sleeveId, symbol, side, withinMs) {
      return orders.some(order => order.sleeveId === sleeveId && order.symbol === symbol && order.side === side
        && order.status === "rejected" && nowFn() - Date.parse(order.completedAt) < withinMs);
    },
    async markApplied(clientOrderId) {
      const order = find(clientOrderId);
      if (!order) return;
      order.appliedAt = nowIso(nowFn);
      await persist();
    },
    liveOrdersToday(day = new Date(nowFn()).toISOString().slice(0, 10)) {
      expireStale();
      return orders.filter(order => (
        order.mode === "browser_live"
        && order.side === "buy"
        && String(order.createdAt).slice(0, 10) === day
        && !["canceled", "expired"].includes(order.status)
      )).length;
    }
  };
}
