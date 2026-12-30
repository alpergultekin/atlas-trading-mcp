import { DEFAULT_RISK_SETTINGS, normalizeRiskSettings } from "/paper-engine.mjs";
import { initTradeAlerts } from "/notifications.mjs";

const $ = selector => document.querySelector(selector);
const MODE_LABELS = {
  day: "Gün İçi",
  breakout: "Breakout",
  momentum: "Momentum",
  aggressive_momentum: "Agresif Trend & Momentum",
  swing: "Swing",
  trend_following: "Trend takibi",
  sector: "Endeks / ETF",
  monthly_strength: "Aylık Güçlü 3",
  trend_club: "Trend Kulübü"
};
const ACTIVE_MODES = new Set(["day", "swing", "breakout", "momentum", "aggressive_momentum", "sector", "trend_following", "monthly_strength", "trend_club"]);
const MODE_DESCRIPTIONS = Object.freeze({
  swing: "Çok günlük (1d) trend ve geri çekilme fırsatlarını takip eder; birkaç gün–hafta tutmaya uygundur.",
  breakout: "Fiyat sıkışması sonrası 20/50 günlük zirveyi yüksek hacimle kıran hisseleri arar.",
  sector: "SPY, QQQ, SMH gibi geniş piyasa ve sektör ETF'lerinde görece güçlü olanı seçer.",
  day: "5 dakikalık mumlarda açılış kırılımı (ORB) ve gün içi ortalama dönüş fırsatlarını tarar.",
  momentum: "5 dakikalık güçlü fiyat ivmesi ve hacim artışıyla kısa vadeli hareketleri yakalar.",
  aggressive_momentum: "5 dakikalık kısa ivme ve yükselen trendle birden fazla pozisyonu sık çevirir.",
  trend_following: "Çok haftalık EMA50/EMA200 trendini ve 20 günlük kırılımı izler; kazananları daha uzun tutar.",
  monthly_strength: "Ayda bir, 23 fondan son 12 ayda en çok yükselen 3'ünü tutar. Yalnızca paper; stop kullanmaz.",
  trend_club: "Hacimle direncini kıran güçlü hisseyi ertesi gün alır, 50 günlük ortalamanın altına inene kadar tutar. Yalnızca paper; stop yalnızca gün kapanışında sınanır."
});
const CONVICTION_OFF_NOTE = "Conviction kapalı — modlar kendi orijinal kurallarıyla bağımsız çalışıyor.";
const CONVICTION_INPUT_IDS = [
  "risk-min-score",
  "risk-max-concurrent",
  "risk-conviction-stop",
  "risk-per-trade",
  "weight-trend",
  "weight-rs",
  "weight-rvol",
  "weight-consolidation",
  "weight-liquidity",
  "weight-fundamentals",
  "weight-news"
];
const START_GUIDE_KEY = "atlas-start-guide-dismissed";
const DEFAULT_CONVICTION_WEIGHTS = Object.freeze({
  trend: 20,
  relativeStrength: 20,
  rvol: 15,
  consolidation: 15,
  liquidityVolatility: 10,
  fundamentals: 10,
  newsSocial: 10
});
const DEFAULT_POLICY = Object.freeze({
  ...DEFAULT_RISK_SETTINGS,
  maxOpenPositions: 1,
  maxTotalExposurePercent: 100,
  maxDrawdownPercent: 10,
  maxTradesPerDay: 5,
  allowedSymbols: [],
  killSwitch: false,
  maxConsecutiveLosses: 3,
  blockEntriesInRiskOff: false,
  minConvictionScore: 65,
  convictionStopLossPct: 14,
  maxConcurrentPositions: 1,
  riskPerTradePct: 1,
  convictionWeights: { ...DEFAULT_CONVICTION_WEIGHTS },
  nightlyResearchEnabled: false,
  convictionEnabled: true,
  extendedHoursEnabled: true,
  mode: "day"
});

const state = {
  tab: "bot",
  policy: { ...DEFAULT_POLICY },
  policySource: "defaults",
  botApi: false,
  botRunning: false,
  killSwitch: false,
  connection: "Kapalı",
  quotes: null,
  snapshot: null,
  ledger: emptyLedger(),
  decisions: [],
  pipeline: null,
  dataSource: "none",
  dataSourceLabel: "Veri yok",
  sessionPhase: "closed",
  sessionPhaseLabel: "Kapalı",
  conviction: null,
  atlasAgeMs: null,
  fallbackReason: null,
  health: null,
  toastTimer: 0,
  lastFocus: null,
  sleeves: [],
  activeSleeveId: "sleeve-1",
  combined: null,
  portfolioComparison: null,
  comparePeriod: "since_cost",
  orderPanel: null,
  browserOrders: [],
  settingsSleeveDirty: false,
  liveGuardrailsDirty: false,
  settingsFormsHydrated: false,
  forceSleeveFormSync: false,
  forceLiveGuardrailSync: false
};

const SETTINGS_SLEEVE_FIELD_IDS = Object.freeze([
  "sleeve-name",
  "sleeve-mode",
  "sleeve-capital",
  "sleeve-order",
  "sleeve-execution-mode"
]);
const LIVE_GUARDRAIL_FIELD_IDS = Object.freeze([
  "live-max-order",
  "live-max-daily",
  "live-max-slippage"
]);

const EXECUTION_LABELS = Object.freeze({
  paper: "Paper",
  browser_dry_run: "Dry-Run",
  browser_live: "Canlı"
});

function emptyLedger() {
  return { cash: DEFAULT_POLICY.capital, equity: DEFAULT_POLICY.capital, dailyLoss: 0, maxDrawdownPct: 0, positions: [], trades: [], source: "empty" };
}

function money(value) {
  return Number.isFinite(value)
    ? new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value)
    : "—";
}

function number(value) {
  return Number.isFinite(value) ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(value) : "—";
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}

async function request(path, options = {}) {
  try {
    const response = await fetch(path, { cache: "no-store", ...options });
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    return { ok: response.ok, status: response.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

async function firstAvailable(paths, options) {
  let last = { ok: false, status: 404, data: null, path: null };
  for (const path of paths) {
    const result = await request(path, options);
    last = { ...result, path };
    if (result.status !== 404) return last;
  }
  return last;
}

function jsonPost(body) {
  return { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) };
}

function jsonPut(body) {
  return { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) };
}

function jsonPatch(body) {
  return { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) };
}

function jsonDelete() {
  return { method: "DELETE", headers: { "Content-Type": "application/json" } };
}

function selectedSleeve() {
  return (state.sleeves || []).find(item => item.id === state.activeSleeveId) || state.sleeves[0] || null;
}

function settingsDrawerOpen() {
  const drawer = $("#settings-drawer");
  return Boolean(drawer && drawer.hidden === false);
}

function isEditingSettingsFields(ids) {
  const active = document.activeElement;
  return Boolean(active && ids.includes(active.id));
}

function shouldSyncSettingsSleeveForm() {
  if (state.forceSleeveFormSync) return true;
  if (state.settingsSleeveDirty) return false;
  if (isEditingSettingsFields(SETTINGS_SLEEVE_FIELD_IDS)) return false;
  if (!state.settingsFormsHydrated) return true;
  if (settingsDrawerOpen()) return false;
  return true;
}

function shouldSyncLiveGuardrailForm() {
  if (state.forceLiveGuardrailSync) return true;
  if (state.liveGuardrailsDirty) return false;
  if (isEditingSettingsFields(LIVE_GUARDRAIL_FIELD_IDS)) return false;
  if (!state.settingsFormsHydrated) return true;
  if (settingsDrawerOpen()) return false;
  return true;
}

function populateSettingsSleeveForm() {
  const sleeve = selectedSleeve();
  if (!sleeve) return false;
  if ($("#sleeve-name")) $("#sleeve-name").value = sleeve.name || "";
  if ($("#sleeve-mode") && ACTIVE_MODES.has(sleeve.mode)) $("#sleeve-mode").value = sleeve.mode;
  if ($("#sleeve-capital")) $("#sleeve-capital").value = sleeve.capital;
  if ($("#sleeve-order")) $("#sleeve-order").value = sleeve.maxOrderValue;
  if ($("#sleeve-execution-mode")) $("#sleeve-execution-mode").value = sleeve.executionMode || "paper";
  state.settingsSleeveDirty = false;
  return true;
}

function populateLiveGuardrailForm() {
  const rails = state.policy.liveGuardrails || {};
  if ($("#live-max-order")) $("#live-max-order").value = rails.maxLiveOrderValue ?? 10;
  if ($("#live-max-daily")) $("#live-max-daily").value = rails.maxLiveOrdersPerDay ?? 3;
  if ($("#live-max-slippage")) $("#live-max-slippage").value = rails.maxSlippagePercent ?? 0.5;
  if ($("#live-fee")) $("#live-fee").value = rails.feePerOrderUsd ?? 1.5;
  state.liveGuardrailsDirty = false;
  return true;
}

function markSettingsFormsHydrated() {
  if (selectedSleeve() && $("#live-max-order")) state.settingsFormsHydrated = true;
}

function requestSleeveFormSync() {
  state.forceSleeveFormSync = true;
  state.settingsSleeveDirty = false;
}

function requestLiveGuardrailSync() {
  state.forceLiveGuardrailSync = true;
  state.liveGuardrailsDirty = false;
}

function bindSettingsFormDirtyTracking() {
  for (const id of SETTINGS_SLEEVE_FIELD_IDS) {
    const field = $(`#${id}`);
    if (!field) continue;
    const markDirty = () => { state.settingsSleeveDirty = true; };
    field.addEventListener("input", markDirty);
    field.addEventListener("change", markDirty);
  }
  for (const id of LIVE_GUARDRAIL_FIELD_IDS) {
    const field = $(`#${id}`);
    if (!field) continue;
    const markDirty = () => { state.liveGuardrailsDirty = true; };
    field.addEventListener("input", markDirty);
    field.addEventListener("change", markDirty);
  }
}

function numberOr(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return Number(value);
}

function readConvictionWeights() {
  return {
    trend: numberOr($("#weight-trend")?.value, state.policy.convictionWeights?.trend ?? 20),
    relativeStrength: numberOr($("#weight-rs")?.value, state.policy.convictionWeights?.relativeStrength ?? 20),
    rvol: numberOr($("#weight-rvol")?.value, state.policy.convictionWeights?.rvol ?? 15),
    consolidation: numberOr($("#weight-consolidation")?.value, state.policy.convictionWeights?.consolidation ?? 15),
    liquidityVolatility: numberOr($("#weight-liquidity")?.value, state.policy.convictionWeights?.liquidityVolatility ?? 10),
    fundamentals: numberOr($("#weight-fundamentals")?.value, state.policy.convictionWeights?.fundamentals ?? 10),
    newsSocial: numberOr($("#weight-news")?.value, state.policy.convictionWeights?.newsSocial ?? 10)
  };
}

function fillConvictionWeights(weights = DEFAULT_CONVICTION_WEIGHTS) {
  if ($("#weight-trend")) $("#weight-trend").value = weights.trend ?? 20;
  if ($("#weight-rs")) $("#weight-rs").value = weights.relativeStrength ?? 20;
  if ($("#weight-rvol")) $("#weight-rvol").value = weights.rvol ?? 15;
  if ($("#weight-consolidation")) $("#weight-consolidation").value = weights.consolidation ?? 15;
  if ($("#weight-liquidity")) $("#weight-liquidity").value = weights.liquidityVolatility ?? 10;
  if ($("#weight-fundamentals")) $("#weight-fundamentals").value = weights.fundamentals ?? 10;
  if ($("#weight-news")) $("#weight-news").value = weights.newsSocial ?? 10;
}

function readPolicyForm() {
  const mode = document.querySelector('input[name="mode"]:checked')?.value || "day";
  if (!ACTIVE_MODES.has(mode)) throw new Error("Bu mod henüz seçilemez.");
  const policy = {
    capital: Number($("#risk-capital").value),
    maxOrderValue: Number($("#risk-order").value),
    maxDailyLossPercent: Number($("#risk-daily").value),
    stopLossPercent: Number($("#risk-stop").value),
    maxOpenPositions: Number($("#risk-positions").value),
    maxTotalExposurePercent: Number($("#risk-exposure").value),
    maxDrawdownPercent: Number($("#risk-drawdown").value),
    maxTradesPerDay: Number($("#risk-trades").value),
    allowedSymbols: Array.isArray(state.policy.allowedSymbols) ? state.policy.allowedSymbols : [],
    killSwitch: state.killSwitch,
    maxConsecutiveLosses: Number($("#risk-consecutive")?.value || state.policy.maxConsecutiveLosses || 3),
    blockEntriesInRiskOff: Boolean($("#risk-riskoff")?.checked),
    minConvictionScore: Number($("#risk-min-score")?.value || state.policy.minConvictionScore || 65),
    convictionStopLossPct: Number($("#risk-conviction-stop")?.value || state.policy.convictionStopLossPct || 14),
    maxConcurrentPositions: Number($("#risk-max-concurrent")?.value || state.policy.maxConcurrentPositions || 1),
    riskPerTradePct: Number($("#risk-per-trade")?.value || state.policy.riskPerTradePct || 1),
    convictionWeights: readConvictionWeights(),
    nightlyResearchEnabled: Boolean($("#risk-nightly")?.checked),
    convictionEnabled: $("#risk-conviction-enabled") ? Boolean($("#risk-conviction-enabled").checked) : state.policy.convictionEnabled !== false,
    extendedHoursEnabled: $("#risk-extended-hours") ? Boolean($("#risk-extended-hours").checked) : state.policy.extendedHoursEnabled !== false,
    mode,
    sleeveId: state.activeSleeveId
  };
  normalizeRiskSettings(policy);
  for (const [key, min, max] of [
    ["maxOpenPositions", 1, 20],
    ["maxTotalExposurePercent", 1, 100],
    ["maxDrawdownPercent", 0.1, 100],
    ["maxTradesPerDay", 1, 100],
    ["minConvictionScore", 0, 100],
    ["convictionStopLossPct", 0.1, 100],
    ["maxConcurrentPositions", 1, 10],
    ["riskPerTradePct", 0.1, 100]
  ]) {
    if (!Number.isFinite(policy[key]) || policy[key] < min || policy[key] > max) {
      throw new Error("Limit değerleri geçerli aralıkta olmalı.");
    }
  }
  return policy;
}

function fillPolicyForm(policy) {
  $("#risk-capital").value = policy.capital;
  $("#risk-order").value = policy.maxOrderValue;
  $("#risk-daily").value = policy.maxDailyLossPercent;
  $("#risk-stop").value = policy.stopLossPercent;
  $("#risk-positions").value = policy.maxOpenPositions;
  $("#risk-exposure").value = policy.maxTotalExposurePercent;
  $("#risk-drawdown").value = policy.maxDrawdownPercent;
  $("#risk-trades").value = policy.maxTradesPerDay;
  if ($("#risk-consecutive")) $("#risk-consecutive").value = policy.maxConsecutiveLosses ?? 3;
  if ($("#risk-riskoff")) $("#risk-riskoff").checked = Boolean(policy.blockEntriesInRiskOff);
  if ($("#risk-nightly")) $("#risk-nightly").checked = Boolean(policy.nightlyResearchEnabled);
  if ($("#risk-conviction-enabled")) $("#risk-conviction-enabled").checked = policy.convictionEnabled !== false;
  if ($("#risk-extended-hours")) $("#risk-extended-hours").checked = policy.extendedHoursEnabled !== false;
  if ($("#risk-min-score")) $("#risk-min-score").value = policy.minConvictionScore ?? 65;
  if ($("#risk-max-concurrent")) $("#risk-max-concurrent").value = policy.maxConcurrentPositions ?? 1;
  if ($("#risk-conviction-stop")) $("#risk-conviction-stop").value = policy.convictionStopLossPct ?? 14;
  if ($("#risk-per-trade")) $("#risk-per-trade").value = policy.riskPerTradePct ?? 1;
  fillConvictionWeights(policy.convictionWeights || DEFAULT_CONVICTION_WEIGHTS);
  const mode = ACTIVE_MODES.has(policy.mode) ? policy.mode : "day";
  const input = document.querySelector(`input[name="mode"][value="${mode}"]`);
  if (input) input.checked = true;
  syncConvictionSettings(policy.convictionEnabled !== false);
  renderModeExplanation(mode);
}

function syncConvictionSettings(enabled) {
  const on = enabled !== false;
  const group = $("#conviction-settings");
  if (group) group.classList.toggle("is-disabled", !on);
  for (const id of CONVICTION_INPUT_IDS) {
    const input = document.getElementById(id);
    if (input) input.disabled = !on;
  }
}

function renderModeExplanation(mode = state.policy.mode) {
  const explanation = $("#mode-explanation");
  if (!explanation) return;
  const label = MODE_LABELS[mode] || "Gün İçi";
  const text = MODE_DESCRIPTIONS[mode] || MODE_DESCRIPTIONS.day;
  explanation.textContent = `${label}: ${text}`;
}

function connectionLabel(snapshot, quotes) {
  const live = [quotes, snapshot].filter(item => item?.connected);
  if (live.length) return "Bağlı";
  if (snapshot?.stale || quotes?.stale) return "Eski veri";
  return "Kapalı";
}

function normalizeLedger(raw, fallbackCapital) {
  if (!raw || typeof raw !== "object") return emptyLedger();
  const positions = Array.isArray(raw.positions) ? raw.positions
    : raw.position ? [raw.position]
    : raw.openPosition ? [raw.openPosition]
    : Array.isArray(raw.state?.positions) ? raw.state.positions
    : raw.state?.openPosition ? [raw.state.openPosition]
    : [];
  const trades = Array.isArray(raw.trades) ? raw.trades
    : Array.isArray(raw.state?.trades) ? raw.state.trades
    : [];
  const cash = Number(raw.cash ?? raw.state?.cash ?? fallbackCapital);
  const equity = Number(raw.equity ?? cash);
  const dailyLoss = Number(raw.dailyLoss ?? raw.state?.dailyLoss ?? 0);
  return {
    cash: Number.isFinite(cash) ? cash : fallbackCapital,
    equity: Number.isFinite(equity) ? equity : fallbackCapital,
    dailyLoss: Number.isFinite(dailyLoss) ? dailyLoss : 0,
    maxDrawdownPct: Number(raw.maxDrawdownPct ?? raw.maxDrawdownPercent ?? 0) || 0,
    positions: positions.filter(item => item && item.symbol),
    trades,
    source: raw.source || "ledger"
  };
}

function fallbackDecisions(multi, quotes) {
  const trades = multi?.report?.trades || multi?.state?.trades || [];
  const fromTrades = trades.slice(0, 12).map(trade => ({
    time: trade.time || trade.at,
    symbol: trade.symbol,
    mode: state.policy.mode,
    action: trade.side === "buy" ? "buy" : "sell",
    reason: trade.reason || (trade.side === "buy" ? "Paper alım kaydedildi." : "Paper satım kaydedildi."),
    checks: []
  }));
  if (fromTrades.length) return fromTrades;
  if (!quotes?.connected) {
    return [{
      time: new Date().toISOString(),
      symbol: "—",
      mode: state.policy.mode,
      action: "hold",
      reason: quotes?.stale ? "Veri eski olduğu için bot bekliyor." : "Atlas verisi yok. Bot yeni giriş yapmaz.",
      checks: [{ name: "Veri güncelliği", passed: false }]
    }];
  }
  if (state.killSwitch) {
    return [{
      time: new Date().toISOString(),
      symbol: "—",
      mode: state.policy.mode,
      action: "hold",
      reason: "Kill Switch açık. Yeni giriş yok.",
      checks: [{ name: "Kill Switch", passed: false }]
    }];
  }
  return [{
    time: new Date().toISOString(),
    symbol: "—",
    mode: state.policy.mode,
    action: "hold",
    reason: state.botRunning ? (multi?.report?.status || "Koşul oluşmadı, bot bekliyor.") : "Bot durdu. Başlatınca kararlar burada görünür.",
    checks: [{ name: "Bot durumu", passed: state.botRunning }]
  }];
}

function actionLabel(action) {
  if (action === "buy" || action === "BUY") return "Al";
  if (action === "sell" || action === "SELL") return "Sat";
  return "Bekle";
}

function renderSleeves() {
  const pills = $("#sleeve-pills");
  if (!pills) return;
  const sleeves = state.sleeves || [];
  pills.innerHTML = sleeves.map(sleeve => {
    const active = sleeve.id === state.activeSleeveId ? " active" : "";
    const running = sleeve.running ? " running" : "";
    const exec = EXECUTION_LABELS[sleeve.executionMode] || "Paper";
    const execClass = sleeve.executionMode === "browser_live" ? "live-browser" : sleeve.executionMode === "browser_dry_run" ? "dry-run" : "paper";
    return `<button type="button" class="sleeve-pill${active}" data-sleeve-id="${escapeHtml(sleeve.id)}">
      <span class="sleeve-pill-top"><span class="sleeve-dot${running}" aria-hidden="true"></span>${escapeHtml(sleeve.name || sleeve.id)}<span class="badge ${execClass} sleeve-exec-badge">${escapeHtml(exec)}</span></span>
      <span class="sleeve-pill-meta">${escapeHtml(MODE_LABELS[sleeve.mode] || sleeve.modeLabel || sleeve.mode)} · ${money(sleeve.equity)} / ${money(sleeve.capital)}</span>
    </button>`;
  }).join("");
  const combined = $("#sleeve-combined");
  if (combined) {
    const show = sleeves.length >= 2 && state.combined;
    combined.hidden = !show;
    combined.textContent = show
      ? `Birleşik özsermaye ${money(state.combined.totalEquity)} · ${state.combined.runningCount} kova çalışıyor`
      : "";
  }
  const add = $("#sleeve-add");
  if (add) add.disabled = sleeves.length >= 4;
  if (shouldSyncSettingsSleeveForm()) populateSettingsSleeveForm();
  if ($("#sleeve-delete")) $("#sleeve-delete").hidden = sleeves.length <= 1;
}

function renderStatus() {
  $("#status-connection").textContent = state.connection;
  $("#status-mode").textContent = MODE_LABELS[state.policy.mode] || "Gün İçi";
  const modeInput = document.querySelector(`input[name="mode"][value="${state.policy.mode}"]`);
  if (modeInput && ACTIVE_MODES.has(state.policy.mode)) modeInput.checked = true;
  renderModeExplanation(state.policy.mode);
  const convictionChecked = $("#risk-conviction-enabled")
    ? Boolean($("#risk-conviction-enabled").checked)
    : state.policy.convictionEnabled !== false;
  syncConvictionSettings(convictionChecked);
  const limit = state.policy.capital * state.policy.maxDailyLossPercent / 100;
  const used = Math.max(0, state.ledger.dailyLoss || 0);
  const pct = limit > 0 ? Math.min(100, used / limit * 100) : 0;
  $("#status-loss-text").textContent = `${money(used)} / ${money(limit)}`;
  $("#status-loss-fill").style.width = `${pct}%`;
  $("#status-loss-meter").setAttribute("aria-valuenow", String(Math.round(pct)));
  const kill = $("#kill-switch");
  kill.setAttribute("aria-pressed", state.killSwitch ? "true" : "false");
  kill.textContent = state.killSwitch ? "Kill Switch açık" : "Kill Switch";
  renderLiveBadge();
}

// The badge must never claim "locked" while a sleeve can send real orders.
function renderLiveBadge() {
  const badge = $("#status-live-badge");
  if (!badge) return;
  const live = (state.sleeves || []).find(item => item.executionMode === "browser_live");
  badge.textContent = !live ? "CANLI · kilitli"
    : state.killSwitch ? "CANLI · Kill Switch ile durduruldu"
      : `CANLI · AÇIK · ${live.name || live.id}`;
  badge.className = live && !state.killSwitch ? "badge live-browser" : "badge locked";
}

function atlasAgeSeconds() {
  const age = Number.isFinite(state.quotes?.ageMs) ? state.quotes.ageMs : state.atlasAgeMs;
  return Number.isFinite(age) ? Math.max(0, Math.round(age / 1000)) : null;
}

function atlasFallbackBanner() {
  const ageSec = atlasAgeSeconds();
  const stale = state.quotes?.stale === true || state.connection === "Eski veri";
  if (state.dataSource === "alpaca-iex") {
    return "Fiyatlar Alpaca IEX’ten geliyor; Atlas’ta görünen fiyat emir anında yine kontrol edilir.";
  }
  if (state.dataSource === "yahoo-extended") {
    if (stale && ageSec != null) {
      return `Atlas kotasyonu ${ageSec} sn önce güncellendi ve taze değil. Atlas sekmesi veri göndermeyi durdurmuş olabilir. Tarama Yahoo 24/5 fiyatlarıyla sürüyor.`;
    }
    if (state.fallbackReason) return `${state.fallbackReason}. Tarama Yahoo 24/5 fiyatlarıyla sürüyor.`;
    return "Atlas bağlı değil. Tarama Yahoo 24/5 fiyatlarıyla sürüyor.";
  }
  if (stale) {
    return ageSec != null
      ? `Atlas verisi ${ageSec} sn önce kaldı. Yahoo 24/5 yedek kaynağı denenir; iki kaynak da eskiyse yeni giriş yok.`
      : "Atlas verisi eski. Yahoo 24/5 yedek kaynağı denenir; iki kaynak da eskiyse yeni giriş yok.";
  }
  return "Atlas bağlantısı kapalı. Yahoo 24/5 ile tarama yapılabilir; Atlas açılırsa canlı kotasyon tercih edilir.";
}

function renderBotState() {
  const banner = $("#bot-state");
  if (state.killSwitch) {
    banner.textContent = "Kill Switch açık. Yeni giriş yok. Devam etmek için Kill Switch’i kapat.";
    return;
  }
  if (state.connection === "Kapalı" || state.connection === "Eski veri") {
    banner.textContent = atlasFallbackBanner();
    return;
  }
  const runningCount = state.combined?.runningCount || (state.botRunning ? 1 : 0);
  if (runningCount >= 2) {
    banner.textContent = `${runningCount} kova paralel çalışıyor. Seçili kova kendi bakiyesi ve modu içinde paper karar verir.`;
    return;
  }
  if (state.botRunning) {
    banner.textContent = "Bot çalışıyor. Limitler ve seçilen mod içinde paper karar verir.";
    return;
  }
  banner.textContent = "Bot durdu. Limitleri kaydet ve Botu başlat.";
}

function renderPositions() {
  const positions = state.ledger.positions || [];
  $("#positions-caption").textContent = positions.length ? `${positions.length} açık paper pozisyon` : "Paper pozisyon yok.";
  if (!positions.length) {
    $("#positions-body").innerHTML = '<tr class="empty-row"><td colspan="7">Açık paper pozisyon yok. Limitleri kaydedip botu başlat.</td></tr>';
    return;
  }
  $("#positions-body").innerHTML = positions.map(item => {
    const qty = Number(item.quantity);
    const entry = Number(item.averageEntry ?? item.entry ?? item.entryPrice);
    const last = Number(item.lastPrice ?? item.price);
    const noStop = state.policy.mode === "monthly_strength";
    const stop = Number(item.stop ?? (!noStop && Number.isFinite(entry) ? entry * (1 - state.policy.stopLossPercent / 100) : NaN));
    const target = Number(item.target ?? NaN);
    const pnl = Number.isFinite(last) && Number.isFinite(entry) && Number.isFinite(qty) ? (last - entry) * qty : Number(item.pnl);
    const pnlClass = !Number.isFinite(pnl) ? "" : pnl >= 0 ? "return-pos" : "return-neg";
    return `<tr>
      <td>${escapeHtml(item.symbol)}</td>
      <td>${number(qty)}</td>
      <td>${money(entry)}</td>
      <td>${money(last)}</td>
      <td>${money(stop)}</td>
      <td>${money(target)}</td>
      <td class="${pnlClass}">${money(pnl)}</td>
    </tr>`;
  }).join("");
}

function scanEmptyReason(pipeline) {
  if (pipeline?.scanReason) return pipeline.scanReason;
  const text = [
    pipeline?.topSignal?.rationale,
    ...(pipeline?.riskGate?.vetoReasons || []),
    pipeline?.riskGate?.neden
  ].filter(Boolean).join(" ");
  if (/Kill Switch/.test(text)) return "Kill Switch açık · tarama yapılmadı";
  if (/eski|bağlı değil|Veri eski|Yahoo/.test(text)) return pipeline?.scanReason || "Atlas ve Yahoo verisi yok veya eski · tarama yapılmadı";
  if (/Günlük zarar/.test(text)) return "Günlük zarar limiti · tarama yapılmadı";
  if (/Azami düşüş|düşüş limiti/.test(text)) return "Azami düşüş limiti · tarama yapılmadı";
  return "Görünür USD hisse yok · tarama yapılmadı";
}

function renderStartGuide() {
  const guide = $("#start-guide");
  if (!guide) return;
  let dismissed = false;
  try { dismissed = localStorage.getItem(START_GUIDE_KEY) === "1"; } catch { dismissed = false; }
  guide.hidden = dismissed;
  guide.classList.toggle("hidden", dismissed);
}

function renderPipeline() {
  const pipeline = state.pipeline;
  const screened = $("#pipeline-screened");
  const candidates = $("#pipeline-candidates");
  const signalEl = $("#pipeline-signal");
  const rationale = $("#pipeline-rationale");
  const gateEl = $("#pipeline-gate");
  const gateReason = $("#pipeline-gate-reason");
  const conviction = pipeline?.conviction || state.conviction;
  const convictionOn = state.policy.convictionEnabled !== false && conviction?.enabled !== false;
  const convictionLine = $("#pipeline-conviction");
  if (convictionLine) convictionLine.classList.toggle("is-disabled", !convictionOn);
  if ($("#pipeline-min-score")) {
    if ($("#pipeline-conviction-state")) $("#pipeline-conviction-state").textContent = convictionOn ? "Açık" : "Kapalı";
    $("#pipeline-min-score").textContent = convictionOn
      ? (Number.isFinite(conviction?.minConvictionScore) ? String(conviction.minConvictionScore) : String(state.policy.minConvictionScore ?? 65))
      : "—";
    $("#pipeline-passed-filters").textContent = convictionOn
      ? (Number.isFinite(conviction?.passedFilters) ? `${conviction.passedFilters}/${conviction.totalFilters || 7}` : "—")
      : "Kapalı";
    const open = Number.isFinite(conviction?.openPositions) ? conviction.openPositions : (state.ledger.positions || []).length;
    const cap = Number.isFinite(conviction?.maxConcurrentPositions) ? conviction.maxConcurrentPositions : (state.policy.maxConcurrentPositions ?? 1);
    $("#pipeline-slots").textContent = convictionOn ? `${open} / ${cap}` : "Kapalı";
    for (const id of ["pipeline-score-wrap", "pipeline-filters-wrap", "pipeline-slots-wrap"]) {
      const wrap = document.getElementById(id);
      if (wrap) wrap.hidden = !convictionOn;
    }
    $("#pipeline-conviction-verdict").textContent = !convictionOn
      ? CONVICTION_OFF_NOTE
      : (conviction?.verdict
        || (conviction?.rejectedReasons && conviction.rejectedReasons[0])
        || (conviction?.selectedSymbol ? `Conviction geçti · ${conviction.selectedSymbol}` : "Conviction filtresi bot döngüsünden sonra görünür."));
  }
  if ($("#pipeline-data-source")) {
    $("#pipeline-data-source").textContent = pipeline?.dataSourceLabel || state.dataSourceLabel || "Veri yok";
  }
  if ($("#pipeline-session-phase")) {
    $("#pipeline-session-phase").textContent = pipeline?.sessionPhaseLabel || state.sessionPhaseLabel || "—";
  }
  if (!screened) return;
  if (!pipeline) {
    screened.textContent = "Henüz tarama yok";
    candidates.textContent = "Aday listesi bot döngüsünden sonra görünür.";
    signalEl.textContent = "Bekle";
    rationale.textContent = "Seçilen paper sinyal burada görünür.";
    gateEl.textContent = "Bekleniyor";
    gateReason.textContent = "İzin veya veto gerekçesi Türkçe yazılır.";
    if ($("#pipeline-neden")) $("#pipeline-neden").textContent = "Neden: karar gerekçesi bot döngüsünden sonra görünür.";
    return;
  }
  const screenedCount = pipeline.screenedCount || 0;
  screened.textContent = pipeline.funnelSummary
    || (screenedCount === 0 ? "0 aday tarandı" : `${screenedCount} aday tarandı`);
  if (screenedCount === 0) {
    candidates.textContent = scanEmptyReason(pipeline);
  } else if (!(pipeline.candidates || []).length) {
    candidates.textContent = "Bu döngüde sıralanan aday yok.";
  } else {
    candidates.innerHTML = (pipeline.candidates || []).slice(0, 8).map(item => {
      const badge = item.inPortfolio || item.sourceTag === "portfolio"
        ? '<span class="badge portfolio-badge">Portföy</span>'
        : item.sourceTag === "watchlist"
          ? '<span class="badge watch-badge">Takip</span>'
          : "";
      const neden = item.neden || (Array.isArray(item.reasons) ? item.reasons[0] : "") || "";
      return `<div class="pipeline-candidate"><strong>${escapeHtml(item.symbol)}</strong> ${badge}<span class="pipeline-candidate-score">${item.score ?? "—"}</span><p>${escapeHtml(neden)}</p></div>`;
    }).join("");
  }
  const signal = pipeline.topSignal;
  signalEl.textContent = signal?.symbol ? `${signal.symbol} · ${signal.side === "buy" ? "Al" : signal.side === "sell" ? "Sat" : "Bekle"}` : "Bekle";
  rationale.textContent = signal?.rationale || "Sinyal gerekçesi yok.";
  const gate = pipeline.riskGate;
  if (!gate) {
    gateEl.textContent = "Bekleniyor";
    gateReason.textContent = "Risk kapısı henüz çalışmadı.";
    if ($("#pipeline-neden")) $("#pipeline-neden").textContent = "Neden: risk kapısı henüz çalışmadı.";
    return;
  }
  gateEl.textContent = gate.decision === "allow" ? "İzin" : gate.decision === "hold" ? "Bekle" : "Veto";
  const neden = gate.neden || (gate.vetoReasons && gate.vetoReasons[0]) || (gate.decision === "allow" ? "İzin: risk kapısı paper girişi onayladı." : "Bekle: risk kapısı beklemeyi kaydetti.");
  gateReason.textContent = neden;
  if ($("#pipeline-neden")) $("#pipeline-neden").textContent = `Neden: ${neden}`;
}

function renderDecisions() {
  const list = $("#decision-list");
  if (!state.decisions.length) {
    list.innerHTML = '<li class="empty-state">Henüz karar yok. Bot başlayınca gerekçeler burada görünür.</li>';
    return;
  }
  const receipts = (state.browserOrders || []).slice(0, 8).map(order => ({
    time: order.completedAt || order.createdAt,
    symbol: order.symbol,
    mode: state.policy.mode,
    action: order.side,
    reason: `${EXECUTION_LABELS[order.mode] || order.mode} · ${order.status} · ${order.neden || order.reason || "Tarayıcı emri"}`,
    checks: [],
    trace: order.trace || []
  }));
  const rows = [...receipts, ...state.decisions].slice(0, 20);
  list.innerHTML = rows.map(item => {
    const failed = (item.checks || []).filter(check => check && check.passed === false);
    const time = item.time ? new Date(item.time).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" }) : "—";
    const trace = Array.isArray(item.trace) && item.trace.length
      ? `<p class="decision-trace">${item.trace.map(step => `${escapeHtml(step.step || "adım")}: ${escapeHtml(step.detail || (step.ok ? "tamam" : "durdu"))}`).join(" · ")}</p>`
      : "";
    return `<li class="decision">
      <div class="decision-top">
        <span>${escapeHtml(time)}</span>
        <strong>${escapeHtml(item.symbol || "—")}</strong>
        <span>${escapeHtml(MODE_LABELS[item.mode] || MODE_LABELS[state.policy.mode])}</span>
        <span class="decision-action">${escapeHtml(actionLabel(item.action))}</span>
      </div>
      <p>${escapeHtml(item.reason || "Gerekçe yok.")}</p>
      ${trace}
      ${failed.length ? `<div class="check-fail">Risk kontrolü kaldı: ${failed.map(check => escapeHtml(check.name || "kontrol")).join(", ")}</div>` : '<div class="check-pass">Risk kontrolleri geçti veya bekleniyor.</div>'}
    </li>`;
  }).join("");
}

function renderUnresolvedLive() {
  const box = $("#live-unresolved");
  const list = $("#live-unresolved-list");
  if (!box || !list) return;
  const open = (state.browserOrders || []).filter(order => order.mode === "browser_live" && order.status === "submitted");
  box.hidden = open.length === 0;
  const key = open.map(order => `${order.clientOrderId}:${order.reason}`).join(",");
  if (list.dataset && list.dataset.key === key) return;
  if (list.dataset) list.dataset.key = key;
  list.replaceChildren(...open.map(order => {
    const row = document.createElement("p");
    const label = document.createElement("span");
    label.textContent = `${order.side === "sell" ? "Sat" : "Al"} ${order.symbol} · $${order.notionalUsd} · ${new Date(order.createdAt).toLocaleTimeString("tr-TR")}${order.reason ? ` · ${order.reason}` : ""} `;
    const buttons = [["filled", "Gerçekleşti"], ["not_filled", "Gerçekleşmedi"]].map(([outcome, text]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = text;
      button.addEventListener("click", () => resolveLiveOrder(order.clientOrderId, outcome));
      return button;
    });
    row.append(label, ...buttons);
    return row;
  }));
}

async function resolveLiveOrder(clientOrderId, outcome) {
  try {
    const result = await request(`/api/bot/orders/${encodeURIComponent(clientOrderId)}/resolve`, jsonPost({ outcome }));
    if (!result.ok) throw new Error(result.data?.error || "Emir sonucu kaydedilemedi.");
    showToast("Emir sonucu kaydedildi.");
    await refresh();
  } catch (error) {
    showToast(error.message);
  }
}

function renderControls() {
  $("#bot-start").disabled = state.botRunning || state.killSwitch;
  $("#bot-stop").disabled = !state.botRunning;
  $("#risk-apply-note").textContent = state.botRunning
    ? "Bot çalışıyor. Kaydedilen limitler bir sonraki döngüden itibaren uygulanır."
    : "Bot dururken kaydedilen limitler hemen geçerli olur.";
}

function renderSettings() {
  $("#settings-connection").textContent = state.connection === "Bağlı"
    ? "Atlas yerel köprüye bağlı."
    : state.connection === "Eski veri"
      ? "Son Atlas okuması güncel değil."
      : "Atlas bağlantısı kapalı.";
  const health = state.health;
  $("#settings-health").textContent = health?.ok
    ? "Yerel sunucu çalışıyor. Broker API canlı yolu kapalı; tarayıcı yürütme opt-in."
    : "Yerel sunucuya ulaşılamadı. Uygulamayı yeniden başlat.";
  if (shouldSyncLiveGuardrailForm()) populateLiveGuardrailForm();
  const panel = state.orderPanel;
  if ($("#dom-calibration-status")) {
    $("#dom-calibration-status").textContent = panel?.calibrated
      ? "Kalibrasyon kayıtlı. Dry-Run ile paneli doğrulayabilirsin."
      : "Kalibrasyon yok. Atlas sekmesinde Al/Sat Panelini Tara.";
  }
  if ($("#dom-calibration-count")) {
    $("#dom-calibration-count").textContent = `Tespit edilen seçici: ${panel?.detectedCount ?? 0}`;
  }
}

function renderAll() {
  renderSleeves();
  renderStatus();
  renderBotState();
  renderStartGuide();
  renderPositions();
  renderPipeline();
  renderDecisions();
  renderControls();
  renderSettings();
  renderUnresolvedLive();
  markSettingsFormsHydrated();
  state.forceSleeveFormSync = false;
  state.forceLiveGuardrailSync = false;
  window.dispatchEvent(new CustomEvent("atlas:state", { detail: getPublicState() }));
}

function getPublicState() {
  return {
    policy: { ...state.policy },
    ledger: state.ledger,
    quotes: state.quotes,
    snapshot: state.snapshot,
    connection: state.connection,
    botRunning: state.botRunning,
    killSwitch: state.killSwitch,
    sleeves: state.sleeves,
    activeSleeveId: state.activeSleeveId,
    combined: state.combined,
    portfolioComparison: state.portfolioComparison,
    comparePeriod: state.comparePeriod
  };
}

async function loadPolicy() {
  const result = await request("/api/risk-policy");
  if (result.ok && result.data) {
    state.botApi = true;
    state.policy = { ...DEFAULT_POLICY, ...result.data, mode: result.data.mode || state.policy.mode };
    state.killSwitch = Boolean(result.data.killSwitch);
    state.policySource = "server";
    fillPolicyForm(state.policy);
    return;
  }
  if (state.policySource === "defaults") fillPolicyForm(state.policy);
  state.policySource = result.status === 404 ? "fallback" : state.policySource;
}

async function savePolicy(policy) {
  const put = await request("/api/risk-policy", jsonPut(policy));
  if (put.ok) {
    state.botApi = true;
    state.policy = { ...state.policy, ...policy, ...(put.data || {}) };
    state.policySource = "server";
    return "Risk limitleri kaydedildi.";
  }
  if (put.status !== 404 && put.data?.error) throw new Error(put.data.error);
  const legacy = {
    capital: policy.capital,
    maxOrderValue: policy.maxOrderValue,
    maxDailyLossPercent: policy.maxDailyLossPercent,
    stopLossPercent: policy.stopLossPercent
  };
  const configured = await request("/api/multi-asset-paper/configure", jsonPost({ risk: legacy }));
  state.policy = { ...state.policy, ...policy };
  state.policySource = "fallback";
  if (configured.ok) return "Limitler kaydedildi. Ek bot limitleri yeni sunucu hazır olunca uygulanır.";
  if (configured.status === 400) return "Limitler bu ekranda tutuldu. Çalışan paper hesabı durunca yeniden kaydet.";
  return "Limitler bu oturumda uygulandı. Sunucu risk kaydı henüz yok.";
}

async function refresh() {
  const [health, snapshot, quotes, botStatus, botPerformance, ledgerNew, decisionsNew, multi, schemaNew, ordersNew] = await Promise.all([
    request("/api/health"),
    request("/api/atlas/snapshot"),
    request("/api/atlas/quotes"),
    firstAvailable(["/api/bot/status"]),
    firstAvailable([`/api/bot/performance?period=${encodeURIComponent(state.comparePeriod || "since_cost")}`]),
    firstAvailable(["/api/paper/ledger", "/api/bot/ledger"]),
    firstAvailable(["/api/bot/decisions"]),
    request("/api/multi-asset-paper/status"),
    request("/api/atlas/order-panel-schema"),
    request("/api/atlas/orders")
  ]);

  state.health = health.data;
  state.snapshot = snapshot.data;
  state.quotes = quotes.data;
  state.connection = connectionLabel(snapshot.data, quotes.data);

  if (botStatus.ok && botStatus.data) {
    state.botApi = true;
    state.botRunning = Boolean(botStatus.data.running ?? botStatus.data.enabled);
    if (botStatus.data.mode) state.policy.mode = botStatus.data.mode;
    if (typeof botStatus.data.killSwitch === "boolean") state.killSwitch = botStatus.data.killSwitch;
    state.sleeves = Array.isArray(botStatus.data.sleeves) ? botStatus.data.sleeves : state.sleeves;
    state.activeSleeveId = botStatus.data.activeSleeveId || state.activeSleeveId;
    state.combined = botStatus.data.combined || state.combined;
    state.portfolioComparison = botStatus.data.portfolioComparison || state.portfolioComparison;
    if (botStatus.data.policy) {
      state.policy = { ...state.policy, ...botStatus.data.policy, mode: botStatus.data.mode || state.policy.mode };
      if ($("#risk-capital") && document.activeElement !== $("#risk-capital")) $("#risk-capital").value = state.policy.capital;
      if ($("#risk-order") && document.activeElement !== $("#risk-order")) $("#risk-order").value = state.policy.maxOrderValue;
    }
    state.pipeline = botStatus.data.pipeline || state.pipeline;
    state.conviction = botStatus.data.conviction || botStatus.data.pipeline?.conviction || state.conviction;
    state.dataSource = botStatus.data.dataSource || botStatus.data.pipeline?.dataSource || state.dataSource;
    state.dataSourceLabel = botStatus.data.dataSourceLabel || botStatus.data.pipeline?.dataSourceLabel || state.dataSourceLabel;
    state.atlasAgeMs = botStatus.data.atlasAgeMs ?? botStatus.data.pipeline?.atlasAgeMs ?? state.atlasAgeMs;
    state.fallbackReason = botStatus.data.fallbackReason || botStatus.data.pipeline?.fallbackReason || null;
    state.sessionPhase = botStatus.data.sessionPhase || botStatus.data.pipeline?.sessionPhase || state.sessionPhase;
    state.sessionPhaseLabel = botStatus.data.sessionPhaseLabel || botStatus.data.pipeline?.sessionPhaseLabel || state.sessionPhaseLabel;
    if (typeof botStatus.data.policy?.extendedHoursEnabled === "boolean") {
      state.policy.extendedHoursEnabled = botStatus.data.policy.extendedHoursEnabled;
    }
    if (botStatus.data.policy?.liveGuardrails) state.policy.liveGuardrails = botStatus.data.policy.liveGuardrails;
    if (botStatus.data.orderPanel) state.orderPanel = botStatus.data.orderPanel;
    if (Array.isArray(botStatus.data.browserOrders)) state.browserOrders = botStatus.data.browserOrders;
  } else {
    state.botRunning = Boolean(multi.data?.config?.enabled);
  }

  if (ledgerNew.ok && ledgerNew.data) {
    state.ledger = normalizeLedger(ledgerNew.data, state.policy.capital);
  } else if (multi.ok && multi.data) {
    state.ledger = normalizeLedger({
      ...(multi.data.report || {}),
      ...(multi.data.state || {}),
      cash: multi.data.report?.cash ?? multi.data.state?.cash,
      equity: multi.data.report?.equity,
      dailyLoss: multi.data.report?.dailyLoss ?? multi.data.state?.dailyLoss,
      position: multi.data.report?.position ?? multi.data.state?.openPosition,
      trades: multi.data.report?.trades ?? multi.data.state?.trades,
      source: "fallback"
    }, state.policy.capital);
  } else {
    state.ledger = emptyLedger();
    state.ledger.cash = state.policy.capital;
    state.ledger.equity = state.policy.capital;
  }

  if (decisionsNew.ok && Array.isArray(decisionsNew.data?.decisions || decisionsNew.data)) {
    state.decisions = decisionsNew.data.decisions || decisionsNew.data;
  } else {
    state.decisions = fallbackDecisions(multi.data, quotes.data);
  }
  if (schemaNew.ok && schemaNew.data) state.orderPanel = schemaNew.data;
  if (ordersNew.ok && Array.isArray(ordersNew.data?.orders)) state.browserOrders = ordersNew.data.orders;
  if (botPerformance.ok && botPerformance.data?.portfolioComparison) {
    state.portfolioComparison = botPerformance.data.portfolioComparison;
  }

  renderAll();
}

async function startBot() {
  const policy = readPolicyForm();
  await savePolicy(policy);
  const started = await firstAvailable(["/api/bot/start"], jsonPost({ mode: policy.mode, sleeveId: state.activeSleeveId }));
  if (started.ok) {
    showToast("Bot başlatıldı.");
    await refresh();
    return;
  }
  if (started.status !== 404 && started.data?.error) throw new Error(started.data.error);
  const fallback = await request("/api/multi-asset-paper/start", jsonPost({
    risk: {
      capital: policy.capital,
      maxOrderValue: policy.maxOrderValue,
      maxDailyLossPercent: policy.maxDailyLossPercent,
      stopLossPercent: policy.stopLossPercent
    }
  }));
  if (!fallback.ok) throw new Error(fallback.data?.error || "Bot başlatılamadı. Atlas’ta en az iki güncel USD sembolü görünür olmalı.");
  showToast("Paper bot başlatıldı.");
  await refresh();
}

async function stopBot() {
  const stopped = await firstAvailable(["/api/bot/stop"], jsonPost({ sleeveId: state.activeSleeveId }));
  if (stopped.ok) {
    showToast("Bot durduruldu.");
    await refresh();
    return;
  }
  const fallback = await request("/api/multi-asset-paper/stop", jsonPost({}));
  if (!fallback.ok && fallback.status !== 404) throw new Error(fallback.data?.error || "Bot durdurulamadı.");
  showToast("Bot durduruldu.");
  await refresh();
}

async function applyKillSwitch(closePositions) {
  const payload = { enabled: true, closePositions: Boolean(closePositions) };
  const killed = await firstAvailable(["/api/bot/kill-switch", "/api/bot/kill"], jsonPost(payload));
  if (!killed.ok) {
    await Promise.all([
      request("/api/multi-asset-paper/stop", jsonPost({})),
      request("/api/atlas-paper/stop", jsonPost({})),
      request("/api/intraday-paper/stop", jsonPost({})),
      request("/api/paper-parallel/stop", jsonPost({}))
    ]);
  }
  state.killSwitch = true;
  state.botRunning = false;
  showToast(closePositions ? "Kill Switch açıldı. Açık paper pozisyonları kapatma isteği gönderildi." : "Kill Switch açıldı. Yeni giriş yok.");
  await refresh();
}

async function clearKillSwitch() {
  const cleared = await firstAvailable(["/api/bot/kill-switch", "/api/bot/kill"], jsonPost({ enabled: false }));
  if (!cleared.ok && cleared.status !== 404 && cleared.data?.error) throw new Error(cleared.data.error);
  if (state.policySource === "server") {
    await request("/api/risk-policy", jsonPut({ ...state.policy, killSwitch: false }));
  }
  state.killSwitch = false;
  showToast("Kill Switch kapatıldı.");
  await refresh();
}

function setTab(tab) {
  state.tab = ["performance", "crypto"].includes(tab) ? tab : "bot";
  for (const button of document.querySelectorAll(".tab")) {
    const active = button.dataset.tab === state.tab;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  }
  for (const name of ["bot", "performance", "crypto"]) {
    const view = $(`#view-${name}`);
    view.classList.toggle("hidden", state.tab !== name);
    view.hidden = state.tab !== name;
  }
}

function openSettings() {
  state.lastFocus = document.activeElement;
  $("#settings-drawer").hidden = false;
  $("#settings-backdrop").hidden = false;
  $("#settings-backdrop").classList.remove("hidden");
  $("#settings-open").setAttribute("aria-expanded", "true");
  requestSleeveFormSync();
  requestLiveGuardrailSync();
  renderSleeves();
  renderSettings();
  markSettingsFormsHydrated();
  state.forceSleeveFormSync = false;
  state.forceLiveGuardrailSync = false;
  $("#settings-close").focus();
}

function closeSettings() {
  $("#settings-drawer").hidden = true;
  $("#settings-backdrop").hidden = true;
  $("#settings-backdrop").classList.add("hidden");
  $("#settings-open").setAttribute("aria-expanded", "false");
  (state.lastFocus || $("#settings-open")).focus();
}

function trapDrawerFocus(event) {
  if ($("#settings-drawer").hidden || event.key !== "Tab") return;
  const focusable = [...$("#settings-drawer").querySelectorAll("button, [href], input, select, textarea")].filter(item => !item.disabled);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

document.querySelectorAll("[data-tab]").forEach(button => button.addEventListener("click", () => setTab(button.dataset.tab)));
document.querySelectorAll("[data-tab-link]").forEach(link => link.addEventListener("click", event => {
  event.preventDefault();
  setTab(link.dataset.tabLink);
}));

$("#start-guide-dismiss")?.addEventListener("click", () => {
  try { localStorage.setItem(START_GUIDE_KEY, "1"); } catch { /* private mode */ }
  renderStartGuide();
});

$("#settings-open").addEventListener("click", openSettings);
$("#settings-close").addEventListener("click", closeSettings);
$("#settings-backdrop").addEventListener("click", closeSettings);
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !$("#settings-drawer").hidden) closeSettings();
  trapDrawerFocus(event);
});

$("#risk-form").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const policy = readPolicyForm();
    const message = await savePolicy(policy);
    $("#risk-message").textContent = message;
    showToast(message);
    await refresh();
  } catch (error) {
    $("#risk-message").textContent = error.message;
  }
});

document.querySelectorAll('input[name="mode"]').forEach(input => input.addEventListener("change", async () => {
  if (!ACTIVE_MODES.has(input.value)) return;
  state.policy.mode = input.value;
  renderStatus();
  renderModeExplanation(input.value);
  if (state.botApi) {
    await request("/api/bot/mode", jsonPost({ mode: input.value, sleeveId: state.activeSleeveId }));
  }
}));

$("#bot-cycle")?.addEventListener("click", async () => {
  try {
    const result = await request("/api/bot/cycle", jsonPost({ sleeveId: state.activeSleeveId }));
    if (!result.ok) throw new Error(result.data?.error || "Paper döngüsü çalışmadı.");
    state.pipeline = result.data?.pipeline || result.data?.trace || state.pipeline;
    state.conviction = result.data?.conviction || result.data?.pipeline?.conviction || state.conviction;
    state.dataSource = result.data?.dataSource || result.data?.pipeline?.dataSource || state.dataSource;
    state.dataSourceLabel = result.data?.dataSourceLabel || result.data?.pipeline?.dataSourceLabel || state.dataSourceLabel;
    state.sessionPhase = result.data?.sessionPhase || result.data?.pipeline?.sessionPhase || state.sessionPhase;
    state.sessionPhaseLabel = result.data?.sessionPhaseLabel || result.data?.pipeline?.sessionPhaseLabel || state.sessionPhaseLabel;
    showToast("Paper karar döngüsü tamamlandı.");
    await refresh();
  } catch (error) {
    showToast(error.message);
  }
});

$("#bot-start").addEventListener("click", async () => {
  try { await startBot(); }
  catch (error) { $("#risk-message").textContent = error.message; showToast(error.message); }
});

$("#bot-stop").addEventListener("click", async () => {
  try { await stopBot(); }
  catch (error) { $("#risk-message").textContent = error.message; }
});

$("#kill-switch").addEventListener("click", async () => {
  if (state.killSwitch) {
    try { await clearKillSwitch(); }
    catch (error) { showToast(error.message); }
    return;
  }
  const dialog = $("#kill-dialog");
  if (typeof dialog.showModal === "function") dialog.showModal();
  else if (window.confirm("Kill Switch açılsın mı? Tamam: pozisyonları kapat. İptal: yalnızca durdur.")) await applyKillSwitch(true);
  else await applyKillSwitch(false);
});

$("#kill-dialog").addEventListener("close", async () => {
  const value = $("#kill-dialog").returnValue;
  if (value === "hold") await applyKillSwitch(false);
  if (value === "close") await applyKillSwitch(true);
});

$("#save-layered-risk")?.addEventListener("click", async () => {
  try {
    const policy = {
      ...state.policy,
      maxConsecutiveLosses: Number($("#risk-consecutive").value),
      blockEntriesInRiskOff: Boolean($("#risk-riskoff").checked),
      minConvictionScore: Number($("#risk-min-score").value),
      convictionStopLossPct: Number($("#risk-conviction-stop").value),
      maxConcurrentPositions: Number($("#risk-max-concurrent").value),
      riskPerTradePct: Number($("#risk-per-trade").value),
      convictionWeights: readConvictionWeights(),
      nightlyResearchEnabled: Boolean($("#risk-nightly")?.checked),
      convictionEnabled: $("#risk-conviction-enabled") ? Boolean($("#risk-conviction-enabled").checked) : state.policy.convictionEnabled !== false,
      extendedHoursEnabled: $("#risk-extended-hours") ? Boolean($("#risk-extended-hours").checked) : state.policy.extendedHoursEnabled !== false,
      killSwitch: state.killSwitch
    };
    const message = await savePolicy(policy);
    $("#layered-risk-message").textContent = "Katmanlı risk kaydedildi.";
    showToast(message);
    fillPolicyForm(state.policy);
    await refresh();
  } catch (error) {
    $("#layered-risk-message").textContent = error.message;
  }
});

$("#reset-defaults").addEventListener("click", async () => {
  try {
    fillPolicyForm(DEFAULT_POLICY);
    const message = await savePolicy({ ...DEFAULT_POLICY, killSwitch: state.killSwitch });
    $("#risk-message").textContent = message;
    showToast("Varsayılan limitler yüklendi.");
    closeSettings();
    await refresh();
  } catch (error) {
    showToast(error.message);
  }
});

$("#reset-paper")?.addEventListener("click", async () => {
  const confirmed = window.confirm("Açık paper pozisyonları ve işlem geçmişi temizlenip bakiye mevcut sermaye ile sıfırlansın mı?");
  if (!confirmed) return;
  try {
    const result = await request("/api/bot/reset-paper", jsonPost({ sleeveId: state.activeSleeveId }));
    if (!result.ok) throw new Error(result.data?.error || "Paper defteri sıfırlanamadı.");
    if ($("#reset-paper-message")) $("#reset-paper-message").textContent = "Paper defteri mevcut sermaye ile sıfırlandı.";
    showToast("Paper bakiyesi sıfırlandı.");
    await refresh();
  } catch (error) {
    if ($("#reset-paper-message")) $("#reset-paper-message").textContent = error.message;
    showToast(error.message);
  }
});

$("#sleeve-pills")?.addEventListener("click", async event => {
  const button = event.target.closest("[data-sleeve-id]");
  if (!button) return;
  try {
    const result = await request(`/api/bot/sleeves/${encodeURIComponent(button.dataset.sleeveId)}/select`, jsonPost({}));
    if (!result.ok) throw new Error(result.data?.error || "Kova seçilemedi.");
    if (Array.isArray(result.data?.sleeves)) state.sleeves = result.data.sleeves;
    if (result.data?.activeSleeveId) state.activeSleeveId = result.data.activeSleeveId;
    requestSleeveFormSync();
    await refresh();
  } catch (error) {
    showToast(error.message);
  }
});

function toggleSleeveForm(show) {
  const form = $("#sleeve-add-form");
  if (!form) return;
  form.hidden = !show;
  form.classList.toggle("hidden", !show);
  if (show && $("#sleeve-add-name")) $("#sleeve-add-name").value = `Kova ${(state.sleeves || []).length + 1}`;
}

$("#sleeve-add")?.addEventListener("click", () => {
  if ((state.sleeves || []).length >= 4) {
    showToast("En fazla 4 paralel kova eklenebilir.");
    return;
  }
  toggleSleeveForm(true);
});

$("#sleeve-add-cancel")?.addEventListener("click", () => toggleSleeveForm(false));

$("#sleeve-add-form")?.addEventListener("submit", async event => {
  event.preventDefault();
  const name = $("#sleeve-add-name")?.value || `Kova ${(state.sleeves || []).length + 1}`;
  const mode = $("#sleeve-add-mode")?.value || "trend_following";
  const capital = Number($("#sleeve-add-capital")?.value);
  if (!Number.isFinite(capital) || capital <= 0) {
    showToast("Kova sermayesi pozitif olmalı.");
    return;
  }
  try {
    const result = await request("/api/bot/sleeves", jsonPost({ name, mode, capital, maxOrderValue: capital }));
    if (!result.ok) throw new Error(result.data?.error || "Kova eklenemedi.");
    toggleSleeveForm(false);
    showToast("Yeni kova eklendi.");
    if (Array.isArray(result.data?.sleeves)) state.sleeves = result.data.sleeves;
    if (result.data?.activeSleeveId) state.activeSleeveId = result.data.activeSleeveId;
    requestSleeveFormSync();
    await refresh();
  } catch (error) {
    showToast(error.message);
  }
});

$("#sleeve-save")?.addEventListener("click", async () => {
  const sleeve = selectedSleeve();
  if (!sleeve) return;
  try {
    const result = await request(`/api/bot/sleeves/${encodeURIComponent(sleeve.id)}`, jsonPatch({
      name: $("#sleeve-name")?.value,
      capital: Number($("#sleeve-capital")?.value),
      maxOrderValue: Number($("#sleeve-order")?.value),
      mode: $("#sleeve-mode")?.value || state.policy.mode,
      executionMode: $("#sleeve-execution-mode")?.value || "paper"
    }));
    if (!result.ok) throw new Error(result.data?.error || "Kova kaydedilemedi.");
    if (Array.isArray(result.data?.sleeves)) state.sleeves = result.data.sleeves;
    if (result.data?.activeSleeveId) state.activeSleeveId = result.data.activeSleeveId;
    if (result.data?.policy) state.policy = { ...state.policy, ...result.data.policy };
    requestSleeveFormSync();
    if ($("#sleeve-settings-message")) $("#sleeve-settings-message").textContent = "Seçili kova kaydedildi.";
    showToast("Seçili kova kaydedildi.");
    await refresh();
  } catch (error) {
    if ($("#sleeve-settings-message")) $("#sleeve-settings-message").textContent = error.message;
    showToast(error.message);
  }
});

$("#sleeve-delete")?.addEventListener("click", async () => {
  const sleeve = selectedSleeve();
  if (!sleeve || (state.sleeves || []).length <= 1) return;
  const confirmed = window.confirm(`${sleeve.name} silinsin mi? Bu kovanın paper bakiyesi ve geçmişi kalkar.`);
  if (!confirmed) return;
  try {
    const result = await request(`/api/bot/sleeves/${encodeURIComponent(sleeve.id)}`, jsonDelete());
    if (!result.ok) throw new Error(result.data?.error || "Kova silinemedi.");
    if (Array.isArray(result.data?.sleeves)) state.sleeves = result.data.sleeves;
    if (result.data?.activeSleeveId) state.activeSleeveId = result.data.activeSleeveId;
    requestSleeveFormSync();
    showToast("Kova silindi.");
    await refresh();
  } catch (error) {
    showToast(error.message);
  }
});

$("#save-live-guardrails")?.addEventListener("click", async () => {
  try {
    const result = await request("/api/risk-policy", jsonPut({
      liveGuardrails: {
        maxLiveOrderValue: Number($("#live-max-order")?.value),
        maxLiveOrdersPerDay: Number($("#live-max-daily")?.value),
        maxSlippagePercent: Number($("#live-max-slippage")?.value),
        ...($("#live-fee")?.value ? { feePerOrderUsd: Number($("#live-fee").value) } : {}),
        requireDomCalibration: true
      }
    }));
    if (!result.ok) throw new Error(result.data?.error || "Canlı limitler kaydedilemedi.");
    const savedPolicy = result.data?.policy || result.data || state.policy;
    state.policy = { ...state.policy, ...savedPolicy, mode: savedPolicy.mode || state.policy.mode };
    requestLiveGuardrailSync();
    populateLiveGuardrailForm();
    if ($("#live-guardrails-message")) $("#live-guardrails-message").textContent = "Canlı tarayıcı limitleri kaydedildi.";
    showToast("Canlı tarayıcı limitleri kaydedildi.");
    await refresh();
  } catch (error) {
    if ($("#live-guardrails-message")) $("#live-guardrails-message").textContent = error.message;
    showToast(error.message);
  }
});

$("#dom-probe-request")?.addEventListener("click", async () => {
  try {
    const result = await request("/api/atlas/order-panel-schema", jsonPost({ requestProbe: true }));
    if (!result.ok) throw new Error(result.data?.error || "Panel taraması istenemedi.");
    if ($("#dom-calibration-message")) $("#dom-calibration-message").textContent = "Tarama istendi. Atlas bağlantısı açıksa panel okunur; hiçbir düğmeye basılmaz.";
    await refresh();
  } catch (error) {
    if ($("#dom-calibration-message")) $("#dom-calibration-message").textContent = error.message;
  }
});

$("#dry-run-test-order")?.addEventListener("click", async () => {
  const quote = state.quotes?.snapshot?.quotes?.[0];
  try {
    const result = await request("/api/atlas/orders/test-dry-run", jsonPost({
      sleeveId: state.activeSleeveId,
      symbol: quote?.symbol || "SPY",
      side: "buy",
      notionalUsd: 5,
      expectedPrice: quote?.price
    }));
    if (!result.ok) throw new Error(result.data?.error || "Dry-Run test emri kuyruğa alınamadı.");
    if ($("#dom-calibration-message")) $("#dom-calibration-message").textContent = "Dry-Run test emri kuyruğa alındı. Gönder tuşuna basılmaz.";
    showToast("Dry-Run test emri kuyruğa alındı.");
    await refresh();
  } catch (error) {
    if ($("#dom-calibration-message")) $("#dom-calibration-message").textContent = error.message;
    showToast(error.message);
  }
});

window.AtlasApp = {
  getState: getPublicState,
  refresh,
  money,
  escapeHtml,
  setComparePeriod(period) {
    state.comparePeriod = period || "since_cost";
  }
};

initTradeAlerts();
fillPolicyForm(state.policy);
bindSettingsFormDirtyTracking();
$("#risk-conviction-enabled")?.addEventListener("change", () => {
  const enabled = Boolean($("#risk-conviction-enabled").checked);
  state.policy.convictionEnabled = enabled;
  syncConvictionSettings(enabled);
  renderPipeline();
});
setTab(location.hash.slice(1));
loadPolicy().then(refresh);
setInterval(refresh, 2500);
