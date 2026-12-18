import { DEFAULT_WATCHLIST, matchWatchlistQuote, normalizeWatchlist, validateWatchlistEntry } from "/watchlist.mjs";

const $ = selector => document.querySelector(selector);
const money = (value, currency) => currency && ["USD", "TRY"].includes(currency)
  ? new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value)
  : `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(value)} ?`;
const number = value => new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 }).format(value);
const DEMO = {
  source: "SYNTHETIC DEMO — not Atlas data",
  connected: false,
  snapshot: {
    capturedAt: new Date().toISOString(),
    listedPositionValue: 18240.55,
    positions: [
      { symbol: "SOXL", price: 43.11, quantity: 50, positionValue: 2155.5, dailyReturn: -75.62, totalReturn: 188.73, currency: "USD" },
      { symbol: "NVDA", price: 171.2, quantity: 12, positionValue: 2054.4, dailyReturn: 31.4, totalReturn: 215.8, currency: "USD" },
      { symbol: "QLD", price: 92.5, quantity: 18, positionValue: 1665, dailyReturn: -18.2, totalReturn: 104.2, currency: "USD" },
      { symbol: "FAS", price: 121.4, quantity: 7, positionValue: 849.8, dailyReturn: 9.1, totalReturn: -38.5, currency: "USD" },
      { symbol: "MSFT", price: 480.3, quantity: 5, positionValue: 2401.5, dailyReturn: 4.7, totalReturn: 211.5, currency: "USD" }
    ]
  }
};

let currentData = null;
let currentQuoteData = null;
let demoMode = false;
let toastTimer;

function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2300);
}

function setConnection(state, ageMs = null) {
  const online = state.connected && !state.stale;
  const banner = $("#connection-banner");
  $("#connection-title").textContent = demoMode ? "Sentetik demo verisi gösteriliyor" : online ? "Atlas yerel köprüye bağlı" : state.stale ? "Atlas verisi güncel değil" : "Atlas bağlantısı kapalı";
  $("#connection-description").textContent = demoMode ? "Bu örnek veriler gerçek hesap veya piyasa verisi içermez." : online ? "Bu zaman, Atlas ekranındaki tablonun son okuma anıdır. Kaynağın piyasa zaman damgası alınmıyor." : state.stale ? "Son görünür tablo okuması 30 saniyeyi geçti. Bu bilgi canlı piyasa zamanı değildir." : "Atlas Connect eklentisinden bağlantıyı başlat. Bu ekran canlı veri uydurmaz.";
  $("#connection-age").textContent = demoMode ? "DEMO" : ageMs == null ? "Henüz veri yok" : ageMs < 1000 ? "Az önce" : `${Math.floor(ageMs / 1000)} sn önce`;
  $("#side-source-state").textContent = demoMode ? "Demo" : online ? "Bağlı" : state.stale ? "Eski veri" : "Kapalı";
  $("#bridge-control-state").textContent = demoMode ? "Sentetik örnek" : online ? "Yerel köprü bağlı" : state.stale ? "Güncellik sınırı aşıldı" : "Bağlantı kapalı";
  $("#bridge-tag").textContent = demoMode ? "Demo" : online ? "Bağlı" : state.stale ? "Eski" : "Bekliyor";
  $("#snapshot-badge").classList.toggle("off", !online && !demoMode);
  $("#snapshot-badge").innerHTML = `<i></i> ${demoMode ? "Sentetik veri" : online ? "Atlas verisi" : state.stale ? "Eski veri" : "Bağlantı yok"}`;
  banner.classList.toggle("connected", online);
}

function renderPositions(snapshot) {
  const positions = snapshot?.positions || [];
  const currencies = [...new Set(positions.map(item => item.currency || null))];
  const commonCurrency = positions.length && currencies.length === 1 ? currencies[0] : null;
  const sum = commonCurrency ? positions.reduce((total, item) => total + item.positionValue, 0) : null;
  $("#total-value").textContent = positions.length ? (sum == null ? "—" : money(sum, commonCurrency)) : "—";
  $("#chart-total").textContent = positions.length ? (sum == null ? "—" : money(sum, commonCurrency)) : "—";
  $("#positions-count").textContent = positions.length ? String(positions.length) : "—";
  const allDailyReturnsKnown = positions.length && positions.every(item => Number.isFinite(item.dailyReturn));
  $("#daily-return").textContent = commonCurrency && allDailyReturnsKnown ? money(positions.reduce((total, item) => total + item.dailyReturn, 0), commonCurrency) : "—";
  $("#total-foot").textContent = positions.length ? (sum == null ? "Para birimi doğrulanamadı" : "Görünür pozisyonların toplamı") : "Atlas bağlantısı bekleniyor";
  $("#positions-caption").textContent = positions.length ? `${positions.length} pozisyon · ${new Date(snapshot.capturedAt).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })} yakalandı` : "Atlas tablo yakalaması bekleniyor";

  if (!positions.length) {
    $("#positions-body").innerHTML = '<tr class="empty-row"><td colspan="6">Atlas\'a bağlandığında görünür pozisyonlar burada listelenecek.</td></tr>';
    $("#chart-empty strong").textContent = "Henüz Atlas verisi alınmadı";
    $("#chart-empty span").textContent = "Bağlandıktan sonra görünür pozisyon dağılımı burada gösterilir.";
    $("#chart-empty").classList.remove("hidden");
    $("#chart-wrap").classList.add("hidden");
    return;
  }
  $("#positions-body").innerHTML = positions.slice(0, 12).map(item => {
    const change = item.dailyReturn;
    const changeClass = change == null ? "" : change >= 0 ? "return-pos" : "return-neg";
    return `<tr><td><span class="symbol-cell"><span class="symbol-avatar">${escapeHtml(item.symbol.slice(0, 2))}</span>${escapeHtml(item.symbol)}</span></td><td>${money(item.price, item.currency)}</td><td>${number(item.quantity)}</td><td>${money(item.positionValue, item.currency)}</td><td class="${changeClass}">${change == null ? "—" : `${change >= 0 ? "+" : "−"}${money(Math.abs(change), item.currency)}`}</td><td>···</td></tr>`;
  }).join("");
  if (!commonCurrency) {
    $("#chart-empty").classList.remove("hidden");
    $("#chart-empty strong").textContent = "Ortak para birimi belirlenemedi";
    $("#chart-empty span").textContent = "Farklı veya bilinmeyen para birimleriyle toplam ve grafik gösterilmiyor.";
    $("#chart-wrap").classList.add("hidden");
    return;
  }
  $("#chart-empty strong").textContent = "Henüz Atlas verisi alınmadı";
  $("#chart-empty span").textContent = "Bağlandıktan sonra görünür pozisyon dağılımı burada gösterilir.";
  $("#chart-empty").classList.add("hidden");
  $("#chart-wrap").classList.remove("hidden");
  renderChart(positions);
}

function renderChart(positions) {
  const svg = $("#portfolio-chart");
  const sorted = [...positions].sort((a, b) => b.positionValue - a.positionValue).slice(0, 12);
  const maximum = Math.max(...sorted.map(item => item.positionValue), 1);
  const barWidth = 32;
  const gap = 22;
  const chartHeight = 172;
  const chartTop = 10;
  const chartBottom = 188;
  const bars = sorted.map((item, index) => {
    const height = Math.max(4, (item.positionValue / maximum) * chartHeight);
    const x = 34 + index * (barWidth + gap);
    const y = chartBottom - height;
    return `<rect x="${x}" y="${y}" width="${barWidth}" height="${height}" rx="5" fill="${index === 0 ? "#86b5ff" : "#527db1"}" opacity="${index === 0 ? "1" : ".72"}"><title>${escapeHtml(item.symbol)} ${money(item.positionValue, item.currency)}</title></rect><text x="${x + barWidth / 2}" y="210" text-anchor="middle" fill="#8190a3" font-size="9">${escapeHtml(item.symbol)}</text>`;
  }).join("");
  const lines = [0, 1, 2, 3].map(i => `<line x1="15" y1="${chartTop + i * 56}" x2="745" y2="${chartTop + i * 56}" stroke="#25303d" stroke-width="1"/>`).join("");
  svg.innerHTML = `${lines}${bars}`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

async function refresh() {
  if (demoMode) {
    currentData = DEMO;
    currentQuoteData = null;
    setConnection({ connected: false }, null);
    renderPositions(DEMO.snapshot);
    renderWatchlist();
    return;
  }
  try {
    const [response, quoteResponse] = await Promise.all([
      fetch("/api/atlas/snapshot", { cache: "no-store" }),
      fetch("/api/atlas/quotes", { cache: "no-store" })
    ]);
    const [data, quoteData] = await Promise.all([response.json(), quoteResponse.json()]);
    currentData = data;
    currentQuoteData = quoteData;
    const states = [data, quoteData].filter(item => item.connected || item.stale).sort((a, b) => (a.ageMs ?? Infinity) - (b.ageMs ?? Infinity));
    const newest = states.find(item => item.connected) || states[0] || data;
    setConnection(newest, newest.ageMs);
    renderPositions(data.snapshot);
    renderWatchlist();
  } catch {
    setConnection({ connected: false }, null);
    renderPositions(null);
    currentData = null;
    currentQuoteData = null;
    renderWatchlist();
  }
}

function getWatchlist() {
  try {
    const saved = JSON.parse(localStorage.getItem("atlas-watchlist") || "null");
    if (Array.isArray(saved)) {
      const normalized = normalizeWatchlist(saved);
      if (saved.some(item => typeof item === "string")) localStorage.setItem("atlas-watchlist", JSON.stringify(normalized));
      return normalized;
    }
  } catch {}
  return [...DEFAULT_WATCHLIST];
}

function saveWatchlist(items) {
  localStorage.setItem("atlas-watchlist", JSON.stringify(items));
  renderWatchlist();
}

function renderWatchlist() {
  const items = getWatchlist();
  const positions = currentData?.snapshot?.positions || [];
  const hasSnapshot = Array.isArray(currentData?.snapshot?.positions);
  const marketLabels = { US: "ABD", BIST: "BIST" };
  const typeLabels = { ETF: "ETF", STOCK: "Hisse", OTHER: "Diğer" };
  $("#watchlist-items").innerHTML = items.length ? items.map(entry => {
    const inPositions = positions.some(position => position.symbol === entry.symbol);
    const status = demoMode ? (inPositions ? "Demo portföyünde" : "Demo veride yok") : hasSnapshot ? (inPositions ? "Portföyde" : "Pozisyon listesinde yok") : "Atlas verisi bekleniyor";
    const key = `${entry.market}:${entry.symbol}`;
    const quoteState = demoMode ? null : matchWatchlistQuote(entry, items, currentQuoteData?.snapshot?.quotes);
    let quoteMarkup = "";
    if (quoteState?.quote) {
      const quote = quoteState.quote;
      const age = currentQuoteData?.ageMs;
      const ageLabel = age == null ? "okuma zamanı bilinmiyor" : age < 1000 ? "az önce okundu" : `${Math.floor(age / 1000)} sn önce okundu`;
      const freshness = currentQuoteData?.stale ? `Eski Atlas ekranı · ${ageLabel}` : `Atlas ekranı · ${ageLabel}`;
      const change = quote.change == null ? "" : quote.changeUnit === "percent"
        ? ` · ${quote.change >= 0 ? "+" : "−"}${Math.abs(quote.change)}%`
        : ` · ${quote.change >= 0 ? "+" : "−"}${money(Math.abs(quote.change), quote.currency)}`;
      quoteMarkup = `<span class="watch-quote"><strong>${money(quote.price, quote.currency)}${change}</strong><small class="${currentQuoteData?.stale ? "stale" : ""}">${freshness}</small></span>`;
    } else if (!demoMode) {
      quoteMarkup = `<span class="watch-quote empty">${quoteState?.status === "ambiguous" ? "Piyasa eşleşmesi belirsiz" : "Atlas görünür fiyatı bekleniyor"}</span>`;
    }
    return `<div class="watch-item"><span class="watch-symbol">${escapeHtml(entry.symbol)}</span><span class="watch-meta">${marketLabels[entry.market]} · ${status}</span><span class="watch-type">${typeLabels[entry.assetType]}</span><button class="remove-symbol" data-remove="${escapeHtml(key)}" aria-label="${escapeHtml(entry.symbol)} sembolünü çıkar">×</button>${quoteMarkup}</div>`;
  }).join("") : '<div class="watch-item"><span class="watch-meta">Henüz sembol yok. Yukarıdan ekleyebilirsin.</span></div>';
}

$("#symbol-form").addEventListener("submit", event => {
  event.preventDefault();
  const input = $("#symbol-input");
  const result = validateWatchlistEntry(input.value, $("#asset-type").value, $("#market").value);
  if (!result.ok) { showToast(result.error); return; }
  const entry = result.entry;
  const items = getWatchlist();
  if (items.some(item => item.market === entry.market && item.symbol === entry.symbol)) { showToast(`${entry.symbol} zaten bu piyasada takip listende.`); return; }
  saveWatchlist([...items, entry]);
  input.value = "";
  showToast(`${entry.symbol} takip listene eklendi.`);
});

$("#watchlist-items").addEventListener("click", event => {
  const button = event.target.closest("[data-remove]");
  if (!button) return;
  const [market, symbol] = button.dataset.remove.split(":");
  saveWatchlist(getWatchlist().filter(entry => entry.market !== market || entry.symbol !== symbol));
  showToast(`${symbol} listeden çıkarıldı.`);
});

$("#add-symbol-open").addEventListener("click", () => $("#symbol-input").focus());
$("#refresh-button").addEventListener("click", () => { demoMode = false; refresh(); showToast("Atlas bağlantı durumu yenilendi."); });
$("#connect-button").addEventListener("click", () => showToast("Atlas sekmesinde Atlas Connect eklentisini açıp bağlantıyı başlat."));
$("#demo-button").addEventListener("click", () => { demoMode = true; refresh(); showToast("Sentetik demo verisi gösteriliyor."); });

document.querySelectorAll("[data-view], [data-view-link]").forEach(link => link.addEventListener("click", event => {
  event.preventDefault();
  const view = link.dataset.view || link.dataset.viewLink;
  if (view === "portfolio") $("#positions-panel").scrollIntoView({ behavior: "smooth" });
  else if (view === "watchlist") $(".watchlist-panel").scrollIntoView({ behavior: "smooth" });
  else if (view !== "overview") showToast(`${link.textContent.trim()} bölümü sonraki geliştirme aşamasında.`);
  document.querySelectorAll(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.view === view));
  $("#crumb-current").textContent = link.textContent.trim();
}));

renderWatchlist();
$("#date-label").textContent = new Intl.DateTimeFormat("tr-TR", { dateStyle: "full" }).format(new Date()).toLocaleUpperCase("tr-TR");
refresh();
setInterval(() => { if (!demoMode) refresh(); }, 2500);
