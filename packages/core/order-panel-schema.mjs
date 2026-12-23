import { readResearchFile, writeResearchFile } from "./research-schedule.mjs";
import { SYMBOL_PATTERN } from "./risk-policy.mjs";

export const ORDER_PANEL_SCHEMA_FILE = "order-panel-schema.json";
export const ORDER_PANEL_PROBE_SCHEMA = "atlas.order-panel-probe.v1";
export const SELECTOR_KEYS = Object.freeze([
  "symbolSelector",
  "buyTabSelector",
  "sellTabSelector",
  "amountInputSelector",
  "priceSelector",
  "submitButtonSelector",
  "confirmButtonSelector"
]);

const MAX_CANDIDATES = 80;
const MAX_FIELD = 180;

export function normalizeAtlasText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("tr-TR")
    .replace(/ı/g, "i")
    .replace(/[^\p{L}\p{N}\s$]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(value, max = MAX_FIELD) {
  if (value == null) return null;
  const text = String(value).replace(/\s+/g, " ").trim();
  return text ? text.slice(0, max) : null;
}

function blobOf(candidate) {
  return normalizeAtlasText([
    candidate?.text,
    candidate?.ariaLabel,
    candidate?.placeholder,
    candidate?.dataTestId,
    candidate?.dataGtmHandle,
    candidate?.role
  ].filter(Boolean).join(" "));
}

export function classifyOrderPanelCandidate(candidate = {}) {
  const blob = blobOf(candidate);
  const text = String(candidate.text || "").trim();
  const kinds = [];
  if (SYMBOL_PATTERN.test(text.toUpperCase()) && text.length <= 12) kinds.push("symbol");
  if (blob === "al" || blob === "alis" || blob === "buy" || blob.startsWith("al ") || /\bal\b/.test(blob) && !/\bsat\b/.test(blob) && blob.length <= 24) {
    kinds.push("buy");
  }
  if (blob === "sat" || blob === "satis" || blob === "sell" || blob.startsWith("sat ") || /\bsat\b/.test(blob) && blob.length <= 24) {
    kinds.push("sell");
  }
  if (/\bpiyasa\b/.test(blob) || blob === "market") kinds.push("marketType");
  if (blob === "limit" || /\blimit\b/.test(blob) && blob.length <= 24) kinds.push("limitType");
  if (/\b(tutar|adet|miktar|quantity|amount)\b/.test(blob) || blob === "$" || candidate.placeholder === "$") kinds.push("amount");
  if (candidate.tag === "input" && (/\b(tutar|adet|miktar|quantity|amount|fiyat|price)\b/.test(blob) || /\$/.test(candidate.placeholder || candidate.ariaLabel || ""))) {
    if (!kinds.includes("amount")) kinds.push("amount");
  }
  if (/\$\s*\d/.test(text) || /\b(fiyat|price|son fiyat)\b/.test(blob)) kinds.push("price");
  if (/\b(emri gonder|emir gonder|gonder|submit)\b/.test(blob)) kinds.push("submit");
  if (/\b(onayla|onay|confirm)\b/.test(blob)) kinds.push("confirm");
  if (/\b(toast|durum|status|basarili|gerceklesti|reddedildi)\b/.test(blob) || candidate.role === "status" || candidate.role === "alert") {
    kinds.push("status");
  }
  if ((blob === "al" || blob === "sat") && (candidate.tag === "button" || candidate.role === "button")) {
    if (!kinds.includes("submit")) kinds.push("submit");
  }
  return [...new Set(kinds)];
}

export function sanitizeProbeCandidate(candidate = {}) {
  const selector = clip(candidate.selector, 240);
  if (!selector) return null;
  return {
    tag: clip(candidate.tag, 24) || "div",
    text: clip(candidate.text, 128) || "",
    ariaLabel: clip(candidate.ariaLabel),
    placeholder: clip(candidate.placeholder),
    dataTestId: clip(candidate.dataTestId, 80),
    dataGtmHandle: clip(candidate.dataGtmHandle, 80),
    role: clip(candidate.role, 40),
    selector,
    kinds: Array.isArray(candidate.kinds) ? candidate.kinds.map(item => String(item).slice(0, 24)).slice(0, 8) : classifyOrderPanelCandidate(candidate)
  };
}

function firstSelector(candidates, kind) {
  return candidates.find(item => (item.kinds || []).includes(kind))?.selector || "";
}

export function mapProbeToSelectors(candidates = []) {
  const list = (Array.isArray(candidates) ? candidates : []).map(sanitizeProbeCandidate).filter(Boolean);
  return {
    symbolSelector: firstSelector(list, "symbol"),
    buyTabSelector: firstSelector(list, "buy"),
    sellTabSelector: firstSelector(list, "sell"),
    amountInputSelector: firstSelector(list, "amount"),
    priceSelector: firstSelector(list, "price"),
    submitButtonSelector: firstSelector(list, "submit") || firstSelector(list, "buy") || firstSelector(list, "sell"),
    confirmButtonSelector: firstSelector(list, "confirm")
  };
}

export function emptySelectors() {
  return Object.fromEntries(SELECTOR_KEYS.map(key => [key, ""]));
}

export function normalizeSelectors(value = {}, fallback = emptySelectors()) {
  const source = value && typeof value === "object" ? value : {};
  const selectors = {};
  for (const key of SELECTOR_KEYS) {
    const next = source[key] === undefined ? fallback[key] : source[key];
    selectors[key] = clip(next, 240) || "";
  }
  return selectors;
}

export function detectedSelectorCount(selectors = {}) {
  return SELECTOR_KEYS.filter(key => Boolean(selectors?.[key])).length;
}

export function isDomCalibrationValid(schema) {
  const selectors = schema?.selectors || {};
  const hasSide = Boolean(selectors.buyTabSelector || selectors.sellTabSelector);
  return Boolean(selectors.amountInputSelector && selectors.submitButtonSelector && hasSide);
}

export function emptyOrderPanelSchema() {
  return {
    schema: ORDER_PANEL_PROBE_SCHEMA,
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt: null,
    confirmed: false,
    probeRequested: false,
    candidates: [],
    selectors: emptySelectors(),
    detectedCount: 0,
    calibrated: false,
    updatedAt: null
  };
}

export function normalizeOrderPanelSchema(value = {}, { current = emptyOrderPanelSchema() } = {}) {
  const source = value && typeof value === "object" ? value : {};
  const candidates = (Array.isArray(source.candidates) ? source.candidates : current.candidates || [])
    .map(sanitizeProbeCandidate)
    .filter(Boolean)
    .slice(0, MAX_CANDIDATES);
  const mapped = candidates.length ? mapProbeToSelectors(candidates) : (current.selectors || emptySelectors());
  const selectors = normalizeSelectors(source.selectors, mapped);
  const pageOrigin = source.pageOrigin === undefined ? (current.pageOrigin || "https://atlas.getmidas.com") : String(source.pageOrigin);
  if (pageOrigin && pageOrigin !== "https://atlas.getmidas.com") {
    throw new Error("DOM kalibrasyonu yalnızca atlas.getmidas.com kökeninden kaydedilebilir");
  }
  const capturedAt = source.capturedAt === undefined ? current.capturedAt : (source.capturedAt ? String(source.capturedAt) : null);
  if (capturedAt && !Number.isFinite(Date.parse(capturedAt))) throw new Error("Kalibrasyon zamanı geçersiz");
  const confirmed = source.confirmed === undefined ? Boolean(current.confirmed) : source.confirmed === true;
  const probeRequested = source.probeRequested === undefined ? Boolean(current.probeRequested) : source.probeRequested === true;
  const calibrated = isDomCalibrationValid({ selectors }) && (confirmed || candidates.length > 0 || Boolean(current.calibrated));
  return {
    schema: ORDER_PANEL_PROBE_SCHEMA,
    pageOrigin: "https://atlas.getmidas.com",
    capturedAt,
    confirmed,
    probeRequested,
    candidates,
    selectors,
    detectedCount: detectedSelectorCount(selectors),
    calibrated: Boolean(calibrated && isDomCalibrationValid({ selectors })),
    updatedAt: new Date().toISOString()
  };
}

export async function loadOrderPanelSchema(reader = readResearchFile) {
  const saved = await reader(ORDER_PANEL_SCHEMA_FILE, null);
  if (!saved) return emptyOrderPanelSchema();
  try {
    return normalizeOrderPanelSchema(saved, { current: emptyOrderPanelSchema() });
  } catch {
    return emptyOrderPanelSchema();
  }
}

export async function saveOrderPanelSchema(value, writer = writeResearchFile, reader = readResearchFile) {
  const current = await loadOrderPanelSchema(reader);
  const next = normalizeOrderPanelSchema(value, { current });
  await writer(ORDER_PANEL_SCHEMA_FILE, next);
  return next;
}

export function publicOrderPanelSchema(schema) {
  const normalized = schema?.schema === ORDER_PANEL_PROBE_SCHEMA ? schema : emptyOrderPanelSchema();
  return {
    ...normalized,
    candidates: [...(normalized.candidates || [])],
    selectors: { ...(normalized.selectors || emptySelectors()) },
    detectedCount: detectedSelectorCount(normalized.selectors),
    calibrated: isDomCalibrationValid(normalized) && Boolean(normalized.confirmed || normalized.candidates?.length)
  };
}
