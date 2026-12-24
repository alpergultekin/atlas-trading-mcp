import { readResearchFile, writeResearchFile } from "./research-schedule.mjs";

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

const CHART_TRIGGER_HANDLES = new Set(["chart-buy", "chart-sell"]);
const AMOUNT_HINT = /\b(tutar|adet|miktar|lot|usd|amount|quantity|qty)\b/;
const SUBMIT_HINT = /\b(emri gonder|emir gonder|emir ver|gonder|submit|alis emri|satis emri|devam)\b/;
const PRICE_FIELD_HINT = /\b(limit|fiyat|price|stop)\b/;
const GENERIC_SELECTORS = new Set(["button", "input", "span", "div", "a", "form", "label", "textarea", "select"]);
const REQUIRED_CALIBRATION_KEYS = Object.freeze([
  "symbolSelector",
  "buyTabSelector",
  "sellTabSelector",
  "amountInputSelector",
  "priceSelector",
  "submitButtonSelector"
]);
let orderPanelSaveChain = Promise.resolve();

function stableCandidateId(candidate) {
  const id = String(candidate?.id || "");
  if (!id || /radix/i.test(id) || /^_r_/i.test(id) || /_r_[a-z0-9]+_/i.test(id)) return "";
  return id;
}

function blobOf(candidate) {
  return normalizeAtlasText([
    candidate?.text,
    candidate?.ariaLabel,
    candidate?.placeholder,
    candidate?.dataTestId,
    candidate?.dataGtmHandle,
    candidate?.role,
    candidate?.nearbyText,
    candidate?.name,
    stableCandidateId(candidate),
    candidate?.inputMode,
    candidate?.type
  ].filter(Boolean).join(" "));
}

const SYMBOL_STOPWORDS = new Set([
  "adet", "tutar", "limit", "piyasa", "al", "sat", "alis", "satis", "buy", "sell", "emir", "ara", "usd", "lot",
  "gizle", "arama", "varlik", "fiyat", "pozisyon", "tam ekran"
]);
const BLOCKED_SYMBOL_HANDLES = new Set(["feedback-dismiss", "global-search-open"]);
const ORDER_PANEL_TICKER_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/;
const AMOUNT_INPUT_FALLBACKS = Object.freeze([
  `[data-state="active"] form input[placeholder="0"]`,
  `[role="tabpanel"][data-state="active"] form input[placeholder="0"]`,
  `form:has([data-gtm-handle="order-submit"]) input[placeholder="0"]`
]);

function isChartTrigger(candidate) {
  return CHART_TRIGGER_HANDLES.has(String(candidate?.dataGtmHandle || ""));
}

function isNumericOrderInput(candidate) {
  if (candidate?.tag !== "input" && candidate?.role !== "textbox" && candidate?.role !== "spinbutton") return false;
  const type = String(candidate?.type || "text").toLowerCase();
  const inputMode = String(candidate?.inputMode || "").toLowerCase();
  return ["", "text", "number", "tel"].includes(type) || inputMode === "decimal" || inputMode === "numeric";
}

function fieldHintText(candidate) {
  return normalizeAtlasText([
    candidate?.nearbyText,
    candidate?.ariaLabel,
    candidate?.placeholder,
    candidate?.name,
    candidate?.text
  ].filter(Boolean).join(" "));
}

export function isPriceLikeOrderInput(candidate = {}) {
  if (!isNumericOrderInput(candidate) && candidate?.tag !== "input") return false;
  return PRICE_FIELD_HINT.test(fieldHintText(candidate));
}

export function isOrderPanelTicker(text) {
  const raw = String(text || "").trim();
  if (!ORDER_PANEL_TICKER_PATTERN.test(raw)) return false;
  if (SYMBOL_STOPWORDS.has(normalizeAtlasText(raw))) return false;
  if (isReservedSideOrActionText(raw)) return false;
  return true;
}

export function isPortfolioSummaryText(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value) return false;
  const dollars = value.match(/\$/g) || [];
  if (dollars.length >= 2) return true;
  if (/^\d+\s*\$/.test(value)) return true;
  if (value.length > 24 && /\$/.test(value) && /%/.test(value)) return true;
  return false;
}

export function isSingleInstrumentPriceText(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value || value.length > 24) return false;
  if (isPortfolioSummaryText(value)) return false;
  if ((value.match(/\$/g) || []).length > 1) return false;
  return /^\$?\s*\d+(?:[.,]\d+)?$/.test(value);
}

export function parseOrderPanelPrice(value) {
  const match = String(value || "").replace(",", ".").match(/(\d+(?:\.\d+)?)/);
  const price = match ? Number(match[1]) : NaN;
  return Number.isFinite(price) ? price : NaN;
}

export function isNonPositivePriceText(text) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (!value || !/\d/.test(value)) return false;
  if (!/^\$?\s*\d+(?:[.,]\d+)?$/.test(value) && !/^\$?\s*0(?:[.,]0+)?$/.test(value)) return false;
  const price = parseOrderPanelPrice(value);
  return !Number.isFinite(price) || price <= 0;
}

function isLimitPriceSelector(candidate = {}) {
  const selector = String(candidate?.selector || "");
  if (/form input\[inputmode=["']numeric["']\]:not\(\[placeholder=["']0["']\]\)/.test(selector)) return true;
  if (/form input\[inputmode=["']decimal["']\]:not\(\[placeholder=["']0["']\]\)/.test(selector)) return true;
  return isPriceLikeOrderInput(candidate);
}

function isCommissionOrSummaryPrice(candidate = {}) {
  if (isPortfolioSummaryText(candidate?.text)) return true;
  const hint = normalizeAtlasText([candidate?.nearbyText, candidate?.ariaLabel, candidate?.text].filter(Boolean).join(" "));
  return /\b(komisyon|commission|ucret|fee|masraf|toplam|total|ozet|summary)\b/.test(hint);
}

function isBlockedSymbolCandidate(candidate = {}) {
  const handle = String(candidate?.dataGtmHandle || "");
  const selector = String(candidate?.selector || "");
  if (BLOCKED_SYMBOL_HANDLES.has(handle)) return true;
  if (/feedback-dismiss|global-search-open/.test(selector)) return true;
  const text = String(candidate?.text || "").trim();
  if (SYMBOL_STOPWORDS.has(normalizeAtlasText(text))) return true;
  return false;
}

function isSafeSymbolCandidate(candidate = {}) {
  if (isBlockedSymbolCandidate(candidate)) return false;
  return isOrderPanelTicker(candidate?.text);
}

function isChartInstrumentPriceSelector(selector) {
  return String(selector || "") === "[data-chart-instrument-price]";
}

function hasHasPseudoSelector(selector) {
  return String(selector || "").includes(":has(");
}

function hasPositiveNumericPrice(text) {
  const price = parseOrderPanelPrice(text);
  return Number.isFinite(price) && price > 0;
}

function isSafePriceCandidate(candidate = {}) {
  const selector = String(candidate?.selector || "");
  if (hasHasPseudoSelector(selector)) return false;
  if (isPortfolioSummaryText(candidate?.text)) return false;
  if (isCommissionOrSummaryPrice(candidate)) return false;
  if (isNonPositivePriceText(candidate?.text)) return false;
  if (isChartInstrumentPriceSelector(selector)) return hasPositiveNumericPrice(candidate?.text);
  if (isLimitPriceSelector(candidate)) return true;
  if (!hasPositiveNumericPrice(candidate?.text)) return false;
  if (isSingleInstrumentPriceText(candidate?.text) && parseOrderPanelPrice(candidate?.text) > 0) return true;
  return false;
}

function isSideAgnosticAmountSelector(selector) {
  const value = String(selector || "");
  return /data-state=["']active["']/.test(value)
    || /form:has\(\[data-gtm-handle=["']order-submit["']\]\)/.test(value)
    || (/placeholder=["']0["']/.test(value) && !/-content-buy|-content-sell/.test(value));
}

export function isSpecificSelector(selector) {
  const value = String(selector || "").trim();
  if (!value) return false;
  if (GENERIC_SELECTORS.has(value.toLowerCase())) return false;
  if (/#radix-/i.test(value) || /#_r_/i.test(value) || /\[id=['"]?radix-/i.test(value)) return false;
  if (value.includes("global-search-open") || value.includes("feedback-dismiss")) return false;
  if (value === `[data-gtm-handle="order-side-switch"]` || value === "[data-gtm-handle='order-side-switch']") return false;
  return true;
}

function isReservedSideOrActionText(text) {
  const value = normalizeAtlasText(text);
  return value === "al" || value === "sat" || value === "alis" || value === "satis" || value === "buy" || value === "sell";
}

export function classifyOrderPanelCandidate(candidate = {}) {
  const blob = blobOf(candidate);
  const text = String(candidate.text || "").trim();
  const kinds = [];
  const chartTrigger = isChartTrigger(candidate);
  const priceLikeInput = isPriceLikeOrderInput(candidate);
  if (!isBlockedSymbolCandidate(candidate) && isOrderPanelTicker(text)) {
    kinds.push("symbol");
  }
  const sideId = String(candidate.id || "");
  if (candidate.dataGtmHandle === "order-side-switch" && (sideId.endsWith("-trigger-buy") || normalizeAtlasText(text) === "al")) {
    kinds.push("buy");
  }
  if (candidate.dataGtmHandle === "order-side-switch" && (sideId.endsWith("-trigger-sell") || normalizeAtlasText(text) === "sat")) {
    kinds.push("sell");
  }
  if (blob === "al" || blob === "alis" || blob === "buy" || blob.startsWith("al ") || /\bal\b/.test(blob) && !/\bsat\b/.test(blob) && blob.length <= 24) {
    kinds.push("buy");
  }
  if (blob === "sat" || blob === "satis" || blob === "sell" || blob.startsWith("sat ") || /\bsat\b/.test(blob) && blob.length <= 24) {
    kinds.push("sell");
  }
  if (/\bpiyasa\b/.test(blob) || blob === "market") kinds.push("marketType");
  if (blob === "limit" || /\blimit\b/.test(blob) && blob.length <= 24) kinds.push("limitType");
  const amountHint = !priceLikeInput && (AMOUNT_HINT.test(blob) || blob === "$" || candidate.placeholder === "$" || /\$/.test(candidate.placeholder || candidate.ariaLabel || candidate.nearbyText || ""));
  const priceHint = priceLikeInput || /\b(fiyat|price|son fiyat)\b/.test(blob) || String(candidate.selector || "") === "[data-chart-instrument-price]";
  if (amountHint) kinds.push("amount");
  if (!priceLikeInput && isNumericOrderInput(candidate) && (amountHint || candidate.inOrderPanel === true || ["decimal", "numeric"].includes(String(candidate.inputMode || "").toLowerCase()))) {
    if (priceHint && !amountHint && candidate.inOrderPanel !== true) kinds.push("price");
    else if (!kinds.includes("amount")) kinds.push("amount");
  }
  if (!priceLikeInput && candidate.tag === "input" && (amountHint || priceHint || /\$/.test(candidate.placeholder || candidate.ariaLabel || ""))) {
    if (priceHint && !amountHint) {
      if (!kinds.includes("price")) kinds.push("price");
    } else if (!kinds.includes("amount")) {
      kinds.push("amount");
    }
  }
  const chartPriceNode = String(candidate.selector || "") === "[data-chart-instrument-price]";
  if (chartPriceNode || (!isPortfolioSummaryText(text) && !isNonPositivePriceText(text) && (priceLikeInput || (isSingleInstrumentPriceText(text) && parseOrderPanelPrice(text) > 0) || (priceHint && !isPortfolioSummaryText(text))))) {
    kinds.push("price");
  }
  if (candidate.dataGtmHandle === "order-submit" || SUBMIT_HINT.test(blob)) kinds.push("submit");
  if (/\b(onayla|onay|confirm)\b/.test(blob)) kinds.push("confirm");
  if (/\b(toast|durum|status|basarili|gerceklesti|reddedildi)\b/.test(blob) || candidate.role === "status" || candidate.role === "alert") {
    kinds.push("status");
  }
  if (!chartTrigger && (candidate.inOrderPanel === true || candidate.tag === "button" || candidate.role === "button")) {
    if ((blob === "al" || blob === "sat" || blob === "alis emri" || blob === "satis emri" || blob === "devam") && (candidate.tag === "button" || candidate.role === "button")) {
      if (!kinds.includes("submit")) kinds.push("submit");
    }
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
    type: clip(candidate.type, 24),
    inputMode: clip(candidate.inputMode, 24),
    name: clip(candidate.name, 80),
    id: clip(candidate.id, 80),
    nearbyText: clip(candidate.nearbyText, 128),
    inOrderPanel: candidate.inOrderPanel === true,
    selector,
    kinds: Array.isArray(candidate.kinds) ? candidate.kinds.map(item => String(item).slice(0, 24)).slice(0, 8) : classifyOrderPanelCandidate(candidate)
  };
}

function firstSelector(candidates, kind, predicate) {
  return candidates.find(item => (item.kinds || []).includes(kind) && isSpecificSelector(item.selector) && (!predicate || predicate(item)))?.selector || "";
}

function isFormControl(item) {
  return item.tag === "input" || item.tag === "textarea" || item.role === "textbox" || item.role === "spinbutton";
}

function isChartTriggerCandidate(item) {
  return item.dataGtmHandle === "chart-buy" || item.dataGtmHandle === "chart-sell";
}

function submitScore(item) {
  if (isChartTriggerCandidate(item) || !isSpecificSelector(item.selector)) return -1;
  const blob = blobOf(item);
  let score = 0;
  if (item.dataGtmHandle === "order-submit") score += 12;
  if ((item.kinds || []).includes("submit")) score += 4;
  if (SUBMIT_HINT.test(blob) || /\b(onayla|confirm)\b/.test(blob)) score += 6;
  if (item.inOrderPanel) score += 5;
  if (item.tag === "button" || item.role === "button") score += 1;
  if ((item.kinds || []).includes("buy") || (item.kinds || []).includes("sell")) score += 1;
  if (item.role === "tab") score -= 4;
  if (item.role !== "tab" && (blob === "al" || blob === "sat" || blob === "alis emri" || blob === "satis emri" || blob === "devam" || blob === "emir ver")) score += 3;
  return score;
}

function isBuyTabCandidate(item) {
  return /trigger-buy/.test(item.selector || "")
    || (item.dataGtmHandle === "order-side-switch" && ((item.kinds || []).includes("buy") || /\bal\b/.test(blobOf(item))));
}

function isSellTabCandidate(item) {
  return /trigger-sell/.test(item.selector || "")
    || (item.dataGtmHandle === "order-side-switch" && ((item.kinds || []).includes("sell") || /\bsat\b/.test(blobOf(item))));
}

function isAmountCandidate(item) {
  return isFormControl(item) && !isPriceLikeOrderInput(item);
}

function preferredAmountSelector(list) {
  const amountItems = list.filter(item => (item.kinds || []).includes("amount") && isSpecificSelector(item.selector) && isAmountCandidate(item));
  const sideAgnostic = amountItems.find(item => isSideAgnosticAmountSelector(item.selector));
  if (sideAgnostic) return sideAgnostic.selector;
  const fallback = amountItems[0]?.selector
    || firstSelector(list, "amount", item => !isPriceLikeOrderInput(item));
  if (fallback && /-content-buy|-content-sell/.test(fallback)) {
    return AMOUNT_INPUT_FALLBACKS[0];
  }
  return fallback || "";
}

export function mapProbeToSelectors(candidates = []) {
  const list = (Array.isArray(candidates) ? candidates : []).map(sanitizeProbeCandidate).filter(Boolean);
  const amountSelector = preferredAmountSelector(list);
  const rankedSubmit = [...list]
    .map(item => ({ item, score: submitScore(item) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  const submitButtonSelector = rankedSubmit[0]?.item.selector
    || firstSelector(list, "submit", item => !isChartTriggerCandidate(item))
    || firstSelector(list, "buy", item => !isChartTriggerCandidate(item) && item.role !== "tab")
    || firstSelector(list, "sell", item => !isChartTriggerCandidate(item) && item.role !== "tab")
    || "";
  return {
    symbolSelector: firstSelector(list, "symbol", item => item.inOrderPanel && isSafeSymbolCandidate(item))
      || firstSelector(list, "symbol", item => /data-chart-instrument-price/.test(item.selector || "") && isSafeSymbolCandidate(item))
      || firstSelector(list, "symbol", item => isSafeSymbolCandidate(item)),
    buyTabSelector: firstSelector(list, "buy", isBuyTabCandidate)
      || firstSelector(list, "buy", item => item.inOrderPanel && item.role === "tab")
      || firstSelector(list, "buy", item => item.inOrderPanel)
      || firstSelector(list, "buy"),
    sellTabSelector: firstSelector(list, "sell", isSellTabCandidate)
      || firstSelector(list, "sell", item => item.inOrderPanel && item.role === "tab")
      || firstSelector(list, "sell", item => item.inOrderPanel)
      || firstSelector(list, "sell"),
    amountInputSelector: amountSelector,
    priceSelector: firstSelector(list, "price", item => item.selector === "[data-chart-instrument-price]" && isSafePriceCandidate(item))
      || firstSelector(list, "price", item => isLimitPriceSelector(item) && isSafePriceCandidate(item))
      || firstSelector(list, "price", item => item.inOrderPanel && !isFormControl(item) && isSafePriceCandidate(item) && item.selector !== "button")
      || firstSelector(list, "price", item => isSafePriceCandidate(item) && item.selector !== "button"),
    submitButtonSelector,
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
  return REQUIRED_CALIBRATION_KEYS.every(key => isSpecificSelector(selectors[key]));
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
  const run = orderPanelSaveChain.catch(() => {}).then(async () => {
    const current = await loadOrderPanelSchema(reader);
    const next = normalizeOrderPanelSchema(value, { current });
    await writer(ORDER_PANEL_SCHEMA_FILE, next);
    return next;
  });
  orderPanelSaveChain = run.catch(() => {});
  return run;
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
