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

function closedTrades(trades) {
  return (trades || []).filter(trade => trade.side === "sell" || trade.side === "stop" || Number.isFinite(trade.pnl));
}

function renderPerformance() {
  const { policy, ledger } = currentState();
  const capital = Number(policy.capital) || 100;
  const equity = Number(ledger.equity);
  const pnl = Number.isFinite(equity) ? equity - capital : NaN;
  const closed = closedTrades(ledger.trades).length;
  $("#perf-equity").textContent = money(equity);
  $("#perf-pnl").textContent = money(pnl);
  $("#perf-pnl").className = Number.isFinite(pnl) ? (pnl >= 0 ? "return-pos" : "return-neg") : "";
  $("#perf-drawdown").textContent = Number.isFinite(ledger.maxDrawdownPct) ? `${Math.abs(ledger.maxDrawdownPct || 0).toFixed(2)}%` : "—";
  $("#perf-closed").textContent = String(closed);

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

window.addEventListener("atlas:state", () => {
  renderPerformance();
  renderWatchlist();
});

renderPerformance();
renderWatchlist();
