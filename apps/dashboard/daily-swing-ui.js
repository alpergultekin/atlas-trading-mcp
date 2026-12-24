import { DEFAULT_WATCHLIST, matchWatchlistQuote, normalizeWatchlist, validateWatchlistEntry } from "/watchlist.mjs";

const $ = selector => document.querySelector(selector);
const names = { vwap: "VWAP dönüşü", orb: "ORB geri test", sweep: "Likidite süpürme", "rsi-bb": "RSI / Bollinger", grid: "Sınırlı grid" };

function money(value) {
  return window.AtlasApp?.money ? window.AtlasApp.money(value) : (Number.isFinite(value) ? `$${value.toFixed(2)}` : "—");
}

function escapeHtml(value) {
  return window.AtlasApp?.escapeHtml ? window.AtlasApp.escapeHtml(value) : String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function pct(value) {
  return Number.isFinite(value) ? `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(2)}%` : "—";
}

function currentState() {
  return window.AtlasApp?.getState?.() || { policy: { capital: 100 }, ledger: { cash: 100, equity: 100, dailyLoss: 0, positions: [], trades: [] }, quotes: null };
}

let comparePeriod = "since_cost";

const PERIOD_BUTTONS = [
  ["24h", "compare-period-24h"],
  ["1d", "compare-period-1d"],
  ["1w", "compare-period-1w"],
  ["1m", "compare-period-1m"],
  ["since_cost", "compare-period-since-cost"]
];

function signedPct(value) {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value).toFixed(2).replace(".", ",");
  if (value > 0) return `+%${abs}`;
  if (value < 0) return `-%${abs}`;
  return "%0,00";
}

function signedMoney(value) {
  if (!Number.isFinite(value)) return "—";
  const formatted = money(Math.abs(value));
  if (value > 0) return `+${formatted}`;
  if (value < 0) return `−${formatted}`;
  return formatted;
}

function leaderText(row) {
  if (!row?.symbol) return "—";
  const pctText = signedPct(row.periodReturnPct ?? row.returnPct);
  const pnl = Number.isFinite(row.periodPnl) ? row.periodPnl : row.unrealizedPnl;
  return Number.isFinite(pnl) ? `${row.symbol} ${pctText} (${signedMoney(pnl)})` : `${row.symbol} ${pctText}`;
}

function ageLabel(ageMs) {
  if (!Number.isFinite(ageMs)) return "";
  const seconds = Math.max(0, Math.round(ageMs / 1000));
  if (seconds < 90) return `${seconds} sn önce`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} dk önce`;
  return `${Math.round(minutes / 60)} sa önce`;
}

function setHidden(node, hidden) {
  if (!node) return;
  node.hidden = hidden;
  node.classList.toggle("hidden", hidden);
}

function paintSigned(node, value, text) {
  if (!node) return;
  node.textContent = text;
  node.className = Number.isFinite(value) ? (value >= 0 ? "return-pos" : "return-neg") : "";
}

function barWidth(value, scale) {
  if (!Number.isFinite(value) || !(scale > 0)) return 0;
  return Math.max(4, Math.min(100, (Math.abs(value) / scale) * 100));
}

function periodCaption(comparison) {
  const label = comparison?.periodLabel || "Maliyet bazlı";
  const windowLabel = comparison?.windowLabel;
  const method = comparison?.methodLabel;
  const parts = [label];
  if (windowLabel && windowLabel !== label) parts.push(windowLabel);
  if (method && method !== label && method !== windowLabel && !method.startsWith(`${label} ·`)) parts.push(method);
  return parts.join(" · ");
}

function paintPeriodButtons() {
  for (const [period, id] of PERIOD_BUTTONS) {
    const button = $(`#${id}`);
    if (button) button.setAttribute("aria-pressed", comparePeriod === period ? "true" : "false");
  }
}

function alphaClass(alpha) {
  if (!Number.isFinite(alpha)) return "badge";
  if (alpha > 0.005) return "badge alpha-ahead";
  if (alpha < -0.005) return "badge alpha-behind";
  return "badge alpha-flat";
}

function renderPortfolioComparison() {
  const card = $("#portfolio-comparison-card");
  if (!card) return;
  comparePeriod = currentState().comparePeriod || comparePeriod;
  paintPeriodButtons();
  const comparison = currentState().portfolioComparison;
  const empty = $("#compare-empty");
  const freshness = $("#compare-freshness");
  const tryNote = $("#compare-try-note");
  const captured = $("#compare-captured");
  const overlap = $("#compare-overlap");
  const periodLabel = $("#compare-period-label");
  const bot = comparison?.total;
  $("#compare-bot-title").textContent = "Bot Toplamı";

  const hideResults = () => {
    setHidden($("#compare-alpha-wrap"), true);
    setHidden($("#compare-grid"), true);
    setHidden($("#compare-bars"), true);
    setHidden($("#compare-table-wrap"), true);
    setHidden($("#compare-highlights"), true);
  };

  if (!comparison) {
    freshness.textContent = "Portföy bekleniyor";
    freshness.className = "badge";
    periodLabel.textContent = "Dönem: Maliyet bazlı · bot başlangıcından / portföy ortalama maliyetinden bugüne";
    empty.textContent = "Mevcut portföy verisi bekleniyor · Midas Atlas portföy tablosunu Atlas Connect ile bağla";
    setHidden(empty, false);
    setHidden(tryNote, true);
    hideResults();
    overlap.textContent = "";
    captured.textContent = "";
    return;
  }

  periodLabel.textContent = `Seçili dönem: ${periodCaption(comparison)}`;

  if (comparison.freshness === "fresh") {
    freshness.textContent = `Taze${comparison.ageMs != null ? ` · ${ageLabel(comparison.ageMs)}` : ""}`;
    freshness.className = "badge fresh";
  } else if (comparison.freshness === "stale") {
    freshness.textContent = `Bayat${comparison.ageMs != null ? ` · ${ageLabel(comparison.ageMs)}` : ""}`;
    freshness.className = "badge stale";
  } else {
    freshness.textContent = "Portföy bekleniyor";
    freshness.className = "badge";
  }

  if (comparison.tryNote) {
    tryNote.textContent = comparison.tryNote;
    setHidden(tryNote, false);
  } else {
    tryNote.textContent = "";
    setHidden(tryNote, true);
  }

  captured.textContent = comparison.capturedAt
    ? `Son Atlas yakalama: ${new Date(comparison.capturedAt).toLocaleString("tr-TR")}${comparison.stale ? " · bayat veri" : " · taze veri"}`
    : "";

  const portfolio = comparison.portfolio;
  const portfolioPeriodReady = Number.isFinite(portfolio?.returnPct);
  if (!comparison.available && !portfolioPeriodReady) {
    empty.textContent = comparison.reason || "Mevcut portföy verisi bekleniyor · Midas Atlas portföy tablosunu Atlas Connect ile bağla";
    setHidden(empty, false);
    hideResults();
    overlap.textContent = "";
    return;
  }

  const periodText = [comparison.periodLabel || "Maliyet bazlı", comparison.windowLabel].filter(Boolean).join(" · ");
  $("#compare-port-period").textContent = periodText;
  $("#compare-bot-period").textContent = periodText;
  $("#compare-port-cost").textContent = money(portfolio?.costBasis);
  $("#compare-port-value").textContent = money(portfolio?.marketValue);
  paintSigned($("#compare-port-pnl"), portfolio?.unrealizedPnl, Number.isFinite(portfolio?.unrealizedPnl) ? signedMoney(portfolio.unrealizedPnl) : "—");
  paintSigned($("#compare-port-return"), portfolio?.returnPct, signedPct(portfolio?.returnPct));
  $("#compare-port-positions").textContent = Number.isFinite(portfolio?.openPositions) ? String(portfolio.openPositions) : "—";

  const winner = portfolio?.topWinner;
  const loser = portfolio?.topLoser;
  const highlightsTitle = comparison.highlightsLabel || portfolio?.highlightsLabel || `${comparison.periodLabel || "Seçili dönem"} öne çıkanları`;
  $("#compare-highlights-title").textContent = highlightsTitle;
  if (winner && loser) {
    $("#compare-port-leaders").textContent = `En çok yükselen: ${leaderText(winner)} · En çok düşen: ${leaderText(loser)}`;
    $("#compare-port-leaders-detail").textContent = `${highlightsTitle} yüzde artış/düşüş oranına göre sıralanır. Parantez içindeki tutar o dönemdeki dolar etkisidir.`;
    setHidden($("#compare-highlights"), false);
  } else {
    $("#compare-port-leaders").textContent = "Bu dönem için hisse bazlı yüzde getiri yok.";
    $("#compare-port-leaders-detail").textContent = "";
    setHidden($("#compare-highlights"), !portfolioPeriodReady);
  }

  if (!comparison.available) {
    empty.textContent = comparison.reason || "Bot karşılaştırması için henüz yeterli geçmiş birikmedi";
    setHidden(empty, false);
    setHidden($("#compare-alpha-wrap"), true);
    setHidden($("#compare-grid"), false);
    setHidden($("#compare-bars"), true);
    setHidden($("#compare-table-wrap"), true);
    $("#compare-bot-capital").textContent = money(bot?.capital);
    $("#compare-bot-equity").textContent = money(bot?.equity);
    paintSigned($("#compare-bot-pnl"), null, "—");
    paintSigned($("#compare-bot-return"), null, "—");
    $("#compare-bot-best").textContent = "Bu dönem için bot kaydı yok";
    $("#compare-bot-positions").textContent = Number.isFinite(bot?.openPositions) ? String(bot.openPositions) : "—";
    $("#compare-bot-trades").textContent = Number.isFinite(bot?.completedTrades) ? String(bot.completedTrades) : "—";
    overlap.textContent = "";
    return;
  }

  setHidden(empty, true);
  const vs = comparison.vsTotal;
  const alpha = vs?.alphaPctPoints;
  const alphaBadge = $("#compare-alpha");
  const alphaAbs = Number.isFinite(alpha) ? Math.abs(alpha).toFixed(2).replace(".", ",") : "—";
  const alphaSigned = !Number.isFinite(alpha) ? "—" : alpha > 0 ? `+${alphaAbs} puan` : alpha < 0 ? `-${alphaAbs} puan` : "0,00 puan";
  alphaBadge.textContent = alphaSigned;
  alphaBadge.className = alphaClass(alpha);
  $("#compare-summary").textContent = vs?.summary || "Karşılaştırma özeti yok.";
  setHidden($("#compare-alpha-wrap"), false);

  $("#compare-bot-capital").textContent = money(bot?.capital);
  $("#compare-bot-equity").textContent = money(bot?.equity);
  paintSigned($("#compare-bot-pnl"), bot?.pnl, signedMoney(bot?.pnl));
  paintSigned($("#compare-bot-return"), bot?.returnPct, signedPct(bot?.returnPct));
  $("#compare-bot-positions").textContent = Number.isFinite(bot?.openPositions) ? String(bot.openPositions) : "—";
  $("#compare-bot-trades").textContent = Number.isFinite(bot?.completedTrades) ? String(bot.completedTrades) : "—";
  const best = comparison.bestSleeve;
  $("#compare-bot-best").textContent = best?.name
    ? `${best.name}${best.modeLabel ? ` · ${best.modeLabel}` : ""} · ${signedPct(best.returnPct)}`
    : "—";
  setHidden($("#compare-grid"), false);

  const scale = Math.max(Math.abs(bot?.returnPct || 0), Math.abs(portfolio?.returnPct || 0), 1);
  const botBar = $("#compare-bar-bot");
  const portBar = $("#compare-bar-port");
  botBar.style.width = `${barWidth(bot?.returnPct, scale)}%`;
  portBar.style.width = `${barWidth(portfolio?.returnPct, scale)}%`;
  botBar.classList.toggle("neg", Number(bot?.returnPct) < 0);
  portBar.classList.toggle("neg", Number(portfolio?.returnPct) < 0);
  $("#compare-bar-bot-label").textContent = signedPct(bot?.returnPct);
  $("#compare-bar-port-label").textContent = signedPct(portfolio?.returnPct);
  setHidden($("#compare-bars"), false);

  const sleeveRows = Array.isArray(comparison.sleeves) ? comparison.sleeves : [];
  const vsById = new Map((comparison.vsSleeves || []).map(item => [item.sleeveId, item]));
  const rows = [
    ...sleeveRows.map(row => {
      const rowVs = vsById.get(row.sleeveId);
      return {
        name: row.name || row.sleeveId,
        mode: row.modeLabel || row.mode || "—",
        periodReturn: signedPct(row.returnPct),
        pnl: signedMoney(row.pnl),
        alpha: rowVs?.alphaLabel || "—",
        alphaValue: rowVs?.alphaPctPoints,
        positions: String(row.openPositions ?? "—")
      };
    }),
    {
      name: "Tüm kovalar",
      mode: "Toplam",
      periodReturn: signedPct(bot?.returnPct),
      pnl: signedMoney(bot?.pnl),
      alpha: vs?.alphaLabel || "—",
      alphaValue: vs?.alphaPctPoints,
      positions: String(bot?.openPositions ?? "—")
    }
  ];
  $("#compare-table-body").innerHTML = rows.map(row => `<tr>
    <td>${escapeHtml(row.name)}</td>
    <td>${escapeHtml(row.mode)}</td>
    <td>${escapeHtml(row.periodReturn)}</td>
    <td>${escapeHtml(row.pnl)}</td>
    <td><span class="${alphaClass(row.alphaValue)} compare-alpha-badge">${escapeHtml(row.alpha)}</span></td>
    <td>${escapeHtml(row.positions)}</td>
  </tr>`).join("");
  setHidden($("#compare-table-wrap"), false);

  const common = Array.isArray(vs?.commonSymbols) ? vs.commonSymbols : [];
  overlap.textContent = common.length
    ? `Ortak semboller: ${common.join(", ")}`
    : "Bot ile USD portföyünde ortak açık sembol yok.";
}

for (const [period, id] of PERIOD_BUTTONS) {
  $(`#${id}`)?.addEventListener("click", async () => {
    comparePeriod = period;
    window.AtlasApp?.setComparePeriod?.(period);
    paintPeriodButtons();
    await window.AtlasApp?.refresh?.();
  });
}

function closedTrades(trades) {
  return (trades || []).filter(trade => trade.side === "sell" || trade.side === "stop" || Number.isFinite(trade.pnl));
}

function renderSleevePerformance() {
  const card = $("#sleeve-performance-card");
  if (!card) return;
  const { sleeves, combined } = currentState();
  const list = Array.isArray(sleeves) ? sleeves : [];
  const show = list.length >= 2;
  card.hidden = !show;
  card.classList.toggle("hidden", !show);
  if (!show) return;
  $("#perf-combined-capital").textContent = money(combined?.totalCapital);
  $("#perf-combined-equity").textContent = money(combined?.totalEquity);
  const pnl = Number(combined?.totalPnl);
  $("#perf-combined-pnl").textContent = money(pnl);
  $("#perf-combined-pnl").className = Number.isFinite(pnl) ? (pnl >= 0 ? "return-pos" : "return-neg") : "";
  $("#perf-combined-running").textContent = String(combined?.runningCount ?? 0);
  $("#sleeve-performance-body").innerHTML = list.map(sleeve => {
    const sleevePnl = Number(sleeve.pnl);
    const pnlClass = !Number.isFinite(sleevePnl) ? "" : sleevePnl >= 0 ? "return-pos" : "return-neg";
    return `<tr>
      <td>${escapeHtml(sleeve.name || sleeve.id)}</td>
      <td>${escapeHtml(sleeve.modeLabel || sleeve.mode)}</td>
      <td>${money(sleeve.capital)}</td>
      <td>${money(sleeve.equity)}</td>
      <td class="${pnlClass}">${money(sleevePnl)}</td>
      <td>${sleeve.positionCount ?? (sleeve.positions || []).length}</td>
      <td>${sleeve.tradeCount ?? (sleeve.trades || []).length}</td>
    </tr>`;
  }).join("");
}

function renderPerformance() {
  const { policy, ledger, sleeves, combined } = currentState();
  const multi = Array.isArray(sleeves) && sleeves.length >= 2 && combined;
  const capital = multi ? Number(combined.totalCapital) : (Number(policy.capital) || 100);
  const equity = multi ? Number(combined.totalEquity) : Number(ledger.equity);
  const pnl = Number.isFinite(equity) ? equity - capital : NaN;
  const closed = multi
    ? sleeves.reduce((sum, sleeve) => sum + closedTrades(sleeve.trades).length, 0)
    : closedTrades(ledger.trades).length;
  $("#perf-equity").textContent = money(equity);
  $("#perf-pnl").textContent = money(pnl);
  $("#perf-pnl").className = Number.isFinite(pnl) ? (pnl >= 0 ? "return-pos" : "return-neg") : "";
  $("#perf-drawdown").textContent = Number.isFinite(ledger.maxDrawdownPct) ? `${Math.abs(ledger.maxDrawdownPct || 0).toFixed(2)}%` : "—";
  $("#perf-closed").textContent = String(closed);
  renderSleevePerformance();
  renderPortfolioComparison();

  const trades = [...(ledger.trades || [])].reverse();
  if (!trades.length) {
    $("#history-body").innerHTML = '<tr class="empty-row"><td colspan="7">Henüz paper işlem yok.</td></tr>';
    $("#equity-empty").classList.remove("hidden");
    $("#equity-wrap").classList.add("hidden");
    $("#equity-caption").textContent = "Paper defteri bekleniyor.";
  } else {
    $("#history-body").innerHTML = ledger.trades.slice(0, 30).map(trade => {
      const side = trade.side === "buy" ? "Al" : trade.side === "stop" ? "Stop" : "Sat";
      const time = trade.time || trade.at;
      return `<tr>
        <td>${time ? new Date(time).toLocaleString("tr-TR") : "—"}</td>
        <td>${escapeHtml(trade.symbol || "—")}</td>
        <td>${side}</td>
        <td>${Number.isFinite(Number(trade.quantity)) ? Number(trade.quantity).toFixed(4) : "—"}</td>
        <td>${money(Number(trade.price))}</td>
        <td>${money(Number(trade.pnl))}</td>
        <td>${escapeHtml(trade.reason || "Paper")}</td>
      </tr>`;
    }).join("");
    renderEquity(capital, ledger.trades);
  }

  try {
    const legacy = JSON.parse(localStorage.getItem("atlas-paper-account") || "null");
    const note = $("#legacy-note");
    if (legacy && (legacy.trades?.length || legacy.positions?.length)) {
      note.hidden = false;
      note.textContent = "Bu tarayıcıda eski bir paper hesap kaydı var. Yeni bot defterine otomatik birleştirilmez.";
    } else {
      note.hidden = true;
    }
  } catch {
    $("#legacy-note").hidden = true;
  }
}

function renderEquity(capital, trades) {
  const points = [capital];
  let equity = capital;
  for (const trade of [...trades].reverse()) {
    if (Number.isFinite(Number(trade.pnl))) equity += Number(trade.pnl);
    else if (trade.side === "buy" && Number.isFinite(Number(trade.value))) equity -= 0;
    points.push(equity);
  }
  const svg = $("#equity-chart");
  const min = Math.min(...points);
  const max = Math.max(...points);
  const span = max - min || 1;
  const coords = points.map((value, index) => {
    const x = 24 + (index / Math.max(points.length - 1, 1)) * 712;
    const y = 200 - ((value - min) / span) * 160;
    return `${x},${y}`;
  }).join(" ");
  svg.innerHTML = `<polyline fill="none" stroke="#9cc4ff" stroke-width="3" points="${coords}"></polyline>
    <text x="24" y="228" fill="#b7c3d1" font-size="13">${escapeHtml(money(min))}</text>
    <text x="640" y="24" fill="#b7c3d1" font-size="13">${escapeHtml(money(max))}</text>`;
  $("#equity-empty").classList.add("hidden");
  $("#equity-wrap").classList.remove("hidden");
  $("#equity-caption").textContent = "Paper işlemlerinden türetilen özsermaye.";
}

function getWatchlist() {
  try {
    const saved = JSON.parse(localStorage.getItem("atlas-watchlist") || "null");
    if (Array.isArray(saved)) return normalizeWatchlist(saved);
  } catch {}
  return [...DEFAULT_WATCHLIST];
}

function saveWatchlist(items) {
  localStorage.setItem("atlas-watchlist", JSON.stringify(items));
  renderWatchlist();
}

function renderWatchlist() {
  const items = getWatchlist();
  const { quotes } = currentState();
  const atlasQuotes = quotes?.connected && !quotes?.stale ? quotes.snapshot?.quotes || [] : [];
  $("#watchlist-items").innerHTML = items.map(entry => {
    const match = matchWatchlistQuote(entry, items, atlasQuotes);
    const price = match?.quote ? money(match.quote.price) : "Fiyat bekleniyor";
    return `<div class="watch-item">
      <span class="watch-symbol">${escapeHtml(entry.symbol)}</span>
      <span>${entry.market === "BIST" ? "BIST" : "ABD"} · ${escapeHtml(entry.assetType)}</span>
      <strong>${escapeHtml(price)}</strong>
      <button type="button" class="button secondary" data-remove="${escapeHtml(entry.market)}:${escapeHtml(entry.symbol)}">Çıkar</button>
    </div>`;
  }).join("") || '<p class="empty-state">Takip listesi boş. Sembol ekleyebilirsin.</p>';
}

$("#strategy-form")?.addEventListener("submit", async event => {
  event.preventDefault();
  const status = $("#strategy-status");
  status.textContent = "Geçmiş mumlar karşılaştırılıyor…";
  try {
    const symbol = $("#strategy-symbol").value.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol)) throw new Error("Geçersiz ABD sembolü");
    const { policy } = currentState();
    const response = await fetch("/api/paper-strategies/compare", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        symbol,
        feeBps: Number($("#strategy-fee").value),
        slippageBps: Number($("#strategy-slip").value),
        risk: {
          capital: policy.capital,
          maxOrderValue: policy.maxOrderValue,
          maxDailyLossPercent: policy.maxDailyLossPercent,
          stopLossPercent: policy.stopLossPercent
        }
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Karşılaştırma yapılamadı");
    $("#strategy-result").innerHTML = `<div class="table-wrap"><table><thead><tr><th>Yöntem</th><th>Getiri</th><th>Azami düşüş</th><th>Kapanan</th><th>Son değer</th></tr></thead><tbody>${
      (data.results || []).map(row => `<tr><td>${escapeHtml(names[row.method] || row.method)}</td><td>${pct(row.returnPct)}</td><td>${pct(row.maxDrawdownPct)}</td><td>${escapeHtml(row.closedTrades)}</td><td>${money(row.equity)}</td></tr>`).join("")
    }</tbody></table></div>`;
    status.textContent = "Karşılaştırma tamamlandı. Geçmiş sonuç gelecek getiriyi göstermez.";
  } catch (error) {
    status.textContent = error.message;
  }
});

$("#symbol-form")?.addEventListener("submit", event => {
  event.preventDefault();
  const result = validateWatchlistEntry($("#symbol-input").value, $("#asset-type").value, $("#market").value);
  if (!result.ok) { $("#strategy-status").textContent = result.error; return; }
  const items = getWatchlist();
  if (items.some(item => item.market === result.entry.market && item.symbol === result.entry.symbol)) return;
  saveWatchlist([...items, result.entry]);
  $("#symbol-input").value = "";
});

$("#watchlist-items")?.addEventListener("click", event => {
  const button = event.target.closest("[data-remove]");
  if (!button) return;
  const [market, symbol] = button.dataset.remove.split(":");
  saveWatchlist(getWatchlist().filter(entry => entry.market !== market || entry.symbol !== symbol));
});

const STAGE_LABELS = {
  insufficient: "Yetersiz veri",
  watch: "İzle",
  setup: "Kurulum",
  ready: "Hazır",
  extended: "Uzamış"
};
const REGIME_LABELS = {
  risk_on: "Risk-on",
  neutral: "Nötr",
  risk_off: "Risk-off"
};

let researchLoadedAt = 0;
let researchLoading = false;

function metricText(value, suffix = "") {
  return Number.isFinite(value) ? `${value}${suffix}` : "—";
}

function renderCandidates(report) {
  const badge = $("#regime-badge");
  const explanation = $("#regime-explanation");
  const list = $("#candidate-list");
  if (!badge || !list) return;
  const regime = report?.regime || "neutral";
  badge.textContent = REGIME_LABELS[regime] || "Nötr";
  badge.className = `badge ${regime === "risk_on" ? "regime-on" : regime === "risk_off" ? "regime-off" : "regime-neutral"}`;
  explanation.textContent = report?.regimeDetail?.explanation || "Piyasa rejimi nötr kabul edildi.";
  const rows = Array.isArray(report?.candidates) ? report.candidates.slice(0, 6) : [];
  if (!rows.length) {
    list.innerHTML = '<p class="empty-state">Puanlanacak aday yok. Takip listesine sembol ekle veya Atlas kotasyonunu bekle.</p>';
    return;
  }
  list.innerHTML = rows.map(item => {
    const metrics = item.metrics || {};
    const reason = (item.reasons || [])[0] || "Gerekçe yok.";
    const warning = (item.warnings || [])[0];
    return `<article class="candidate">
      <div class="candidate-top">
        <strong>${escapeHtml(item.symbol)}</strong>
        <span>Puan ${escapeHtml(item.score)}</span>
        <span>${escapeHtml(STAGE_LABELS[item.stage] || item.stage || "İzle")}</span>
      </div>
      <div class="candidate-metrics">RVOL ${escapeHtml(metricText(metrics.rvol))} · Sıkılık ${escapeHtml(metricText(metrics.tightness))} · Kırılım ${escapeHtml(metricText(metrics.breakoutDistancePct, "%"))}</div>
      <p>${escapeHtml(reason)}</p>
      ${warning ? `<p class="hint">${escapeHtml(warning)}</p>` : ""}
    </article>`;
  }).join("");
}

function renderBacktest(report) {
  if (!$("#backtest-summary")) return;
  $("#bt-trades").textContent = Number.isFinite(report?.tradeCount) ? String(report.tradeCount) : "—";
  $("#bt-winrate").textContent = Number.isFinite(report?.winRate) ? `${Math.round(report.winRate * 100)}%` : "—";
  $("#bt-expectancy").textContent = Number.isFinite(report?.expectancy) ? String(report.expectancy) : "—";
  $("#bt-drawdown").textContent = Number.isFinite(report?.maxDrawdownPct) ? `${report.maxDrawdownPct}%` : "—";
  $("#bt-vetoes").textContent = Number.isFinite(report?.vetoCount) ? String(report.vetoCount) : "—";
  $("#backtest-summary").textContent = report?.summary
    || "Eğitim özeti için backtest çalıştır. Canlı defter değişmez.";
}

async function runPaperBacktest() {
  const button = $("#backtest-run");
  const summary = $("#backtest-summary");
  if (!summary) return;
  if (button) button.disabled = true;
  summary.textContent = "Aynı motorla paper backtest çalışıyor…";
  try {
    const mode = currentState().policy?.mode || "swing";
    const response = await fetch(`/api/bot/backtest?mode=${encodeURIComponent(mode)}&symbol=SPY`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Backtest çalışmadı");
    renderBacktest(data);
  } catch (error) {
    summary.textContent = error.message || "Backtest çalışmadı.";
  } finally {
    if (button) button.disabled = false;
  }
}

$("#backtest-run")?.addEventListener("click", () => {
  runPaperBacktest();
});

function renderMorningBrief(brief) {
  if (!$("#morning-brief-status")) return;
  $("#morning-brief-status").textContent = brief?.enabled
    ? "Sabah özeti açık. Özet yalnızca yerel paper kayıtlardan üretilir."
    : "Sabah özeti kapalı. Ayarlar’dan açılabilir; yine de son yerel özet gösterilir.";
  const highlights = Array.isArray(brief?.highlights) ? brief.highlights : [];
  $("#morning-brief-list").innerHTML = highlights.length
    ? highlights.map(item => `<li>${escapeHtml(item)}</li>`).join("")
    : "<li>Henüz sabah özeti yok.</li>";
}

function renderPostmortem(report) {
  if (!$("#pm-executed")) return;
  $("#pm-executed").textContent = Number.isFinite(report?.counts?.executed) ? String(report.counts.executed) : "—";
  $("#pm-holds").textContent = Number.isFinite(report?.counts?.holds) ? String(report.counts.holds) : "—";
  $("#pm-vetoed").textContent = Number.isFinite(report?.counts?.vetoed) ? String(report.counts.vetoed) : "—";
  const filter = report?.topProtectiveRule;
  $("#pm-filter").textContent = filter
    ? `En çok koruyan filtre: ${filter.label} (${filter.count} veto).`
    : "Bugün kayda geçen bir risk vetosu yok.";
  const highlights = Array.isArray(report?.highlights) ? report.highlights : [];
  $("#pm-highlights").innerHTML = highlights.length
    ? highlights.map(item => `<li>${escapeHtml(item)}</li>`).join("")
    : "<li>Henüz gün sonu incelemesi yok.</li>";
}

async function refreshResearch(force = false) {
  if (researchLoading) return;
  if (!force && Date.now() - researchLoadedAt < 45_000) return;
  researchLoading = true;
  try {
    const symbols = getWatchlist().map(item => item.symbol).join(",");
    const [candidates, postmortem, brief] = await Promise.all([
      fetch(`/api/research/candidates?symbols=${encodeURIComponent(symbols)}`, { cache: "no-store" }).then(response => response.ok ? response.json() : null).catch(() => null),
      fetch("/api/bot/postmortem", { cache: "no-store" }).then(response => response.ok ? response.json() : null).catch(() => null),
      fetch("/api/research/morning-brief", { cache: "no-store" }).then(response => response.ok ? response.json() : null).catch(() => null)
    ]);
    if (candidates) renderCandidates(candidates);
    if (postmortem) renderPostmortem(postmortem);
    if (brief) renderMorningBrief(brief);
    researchLoadedAt = Date.now();
  } finally {
    researchLoading = false;
  }
}

window.addEventListener("atlas:state", () => {
  renderPerformance();
  renderWatchlist();
  refreshResearch();
});

renderPerformance();
renderWatchlist();
refreshResearch(true);
