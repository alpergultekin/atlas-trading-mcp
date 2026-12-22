import {initTradeAlerts,publishTradeAlert,watchLongLevels} from "/notifications.mjs";
import { DEFAULT_WATCHLIST, matchWatchlistQuote, normalizeWatchlist, PERFORMANCE_PERIODS, quoteFromPosition, quotePeriodReturns, returnsFromAtlas, validateWatchlistEntry } from "/watchlist.mjs";
import { DEFAULT_RISK_SETTINGS, applyPaperOrder, createPaperAccount, evaluatePaperOrder, normalizeRiskSettings, triggerPaperStops } from "/paper-engine.mjs";
import { buildLocalCouncil, buildPaperStrategyProposal } from "/council-engine.mjs";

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
const readLocal = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
let riskSettings;
try { riskSettings = normalizeRiskSettings(readLocal("atlas-risk-settings", DEFAULT_RISK_SETTINGS)); }
catch { riskSettings = normalizeRiskSettings(); }
let paperAccount = createPaperAccount(riskSettings, readLocal("atlas-paper-account", {}));
let tradingMode = readLocal("atlas-trading-mode", "analysis");
let assistedDraft = null;
let riskFormDirty = false;
let activePaperStrategy = readLocal("atlas-paper-strategy", null);

function savePaperAccount() { localStorage.setItem("atlas-paper-account", JSON.stringify(paperAccount)); }

function currentDailyLoss() {
  const today = new Date().toLocaleDateString("en-CA");
  return paperAccount.trades.filter(trade => trade.at && new Date(trade.at).toLocaleDateString("en-CA") === today && Number(trade.realizedPnl) < 0)
    .reduce((sum, trade) => sum + Math.abs(trade.realizedPnl), 0);
}

function matchingPaperQuotes() {
  if (!currentQuoteData?.connected || currentQuoteData.stale) return [];
  return (currentQuoteData.snapshot?.quotes || []).filter(item => item.currency === "USD" && Number.isFinite(item.price) && item.price > 0);
}

function paperPrice(symbol) { return matchingPaperQuotes().find(item => item.symbol === symbol)?.price ?? null; }

function renderPaper() {
  const mode = $("#trading-mode");
  if (!mode) return;
  mode.value = tradingMode;
  const descriptions = {
    analysis: "Yalnızca Atlas verisini oku ve analiz et. Emir formu kapalıdır.",
    paper: "Güncel, görünür Atlas kotasyonuyla yerel sanal alım ve satım simüle edilir.",
    assisted: "Önce emir taslağı oluşturulur. Ardından ayrıca onaylayarak yalnızca sanal işlem yapılır.",
    live: "Canlı modu seçtin. Aracı kurum API'si ve ayrı güvenlik incelemesi bulunmadığı için canlı emir yürütme kilitli kalır."
  };
  const modeLabels = { analysis: "Analiz", paper: "Paper Trading", assisted: "Destekli", live: "Canlı · kilitli" };
  $("#mode-pill-label").textContent = modeLabels[tradingMode] || modeLabels.analysis;
  $("#mode-description").textContent = descriptions[tradingMode] || descriptions.analysis;
  $("#paper-submit").classList.toggle("hidden", tradingMode !== "paper");
  $("#assisted-actions").classList.toggle("hidden", tradingMode !== "assisted");
  $("#paper-order-form").classList.toggle("inactive", !["paper", "assisted"].includes(tradingMode));
  $("#paper-order-form").querySelectorAll("select,input").forEach(input => { input.disabled = !["paper", "assisted"].includes(tradingMode); });
  $("#paper-tag").textContent = tradingMode === "paper" || tradingMode === "assisted" ? "Hazır" : tradingMode === "live" ? "Kilitli" : "Kapalı";
  $("#paper-status").textContent = tradingMode === "live" ? "Broker adaptörü yok · emir gönderilmez" : tradingMode === "analysis" ? "Analiz modu · emir kapalı" : "Yerel sanal işlem simülatörü";
  if (!riskFormDirty) {
    $("#risk-capital").value = riskSettings.capital;
    $("#risk-order-limit").value = riskSettings.maxOrderValue;
    $("#risk-daily-loss").value = riskSettings.maxDailyLossPercent;
    $("#risk-stop-loss").value = riskSettings.stopLossPercent;
  }
  const positions = paperAccount.positions;
  const quotes = matchingPaperQuotes();
  const heldSymbols = positions.map(item => item.symbol);
  const choices = [...new Set([...quotes.map(item => item.symbol), ...heldSymbols])];
  const symbolSelect = $("#paper-symbol");
  const previousSymbol = symbolSelect.value;
  symbolSelect.innerHTML = choices.length ? choices.map(symbol => `<option value="${escapeHtml(symbol)}">${escapeHtml(symbol)}</option>`).join("") : '<option value="">Güncel görünür USD kotasyonu yok</option>';
  if (choices.includes(previousSymbol)) symbolSelect.value = previousSymbol;
  updatePaperQuote();
  const dailyLossLimit = riskSettings.capital * riskSettings.maxDailyLossPercent / 100;
  $("#paper-cash").textContent = money(paperAccount.cash, "USD");
  $("#paper-daily-loss").textContent = `${money(currentDailyLoss(), "USD")} / ${money(dailyLossLimit, "USD")}`;
  $("#paper-position-count").textContent = String(positions.length);
  $("#risk-summary").textContent = `Günlük sanal zarar tavanı ${money(dailyLossLimit, "USD")} · Her sanal pozisyonda stop eşiği ${riskSettings.stopLossPercent}%`;
  $("#paper-trades").innerHTML = paperAccount.trades.length ? paperAccount.trades.slice(0, 12).map(trade => {
    const side = trade.side === "stop" ? "Stop simülasyonu" : trade.side === "buy" ? "Alım simülasyonu" : "Satım simülasyonu";
    return `<tr><td>${new Date(trade.at).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</td><td>${escapeHtml(trade.symbol)}</td><td>${side}</td><td>${number(trade.quantity)}</td><td>${money(trade.price, "USD")}</td><td>${trade.reason ? escapeHtml(trade.reason) : "Paper"}</td></tr>`;
  }).join("") : '<tr class="empty-row"><td colspan="6">Henüz sanal işlem yok.</td></tr>';
}

function updatePaperQuote() {
  const symbol = $("#paper-symbol")?.value;
  const price = paperPrice(symbol);
  const position = paperAccount.positions.find(item => item.symbol === symbol);
  $("#paper-quote").textContent = price == null ? "Güncel görünür USD kotasyonu yok. Bu sembolde simüle işlem açılamaz." : `Atlas ekranı ${symbol} · ${money(price, "USD")} · son yerel okuma`;
  $("#paper-side").querySelector('option[value="sell"]').disabled = !position;
  $("#paper-submit").disabled = price == null;
  $("#draft-button").disabled = price == null;
}

function acceptPaperAction() {
  const side = $("#paper-side").value;
  const symbol = $("#paper-symbol").value;
  const quantity = Number($("#paper-quantity").value);
  const price = paperPrice(symbol);
  const evaluated = evaluatePaperOrder({ side, symbol, quantity, price, account: paperAccount, settings: riskSettings, dailyLoss: currentDailyLoss() });
  if (!evaluated.allowed) throw new Error(evaluated.errors.join(". "));
  paperAccount = applyPaperOrder({ side, symbol, quantity, price, account: paperAccount, settings: riskSettings });
  const newTrade=paperAccount.trades[0];
  publishTradeAlert({id:"local-paper/"+newTrade.at+"/"+newTrade.symbol+"/"+newTrade.side,
    title:"Paper "+(side==="buy"?"alım":"satım")+" kaydedildi",
    body:symbol+" · "+quantity+" adet · $"+price.toFixed(2)+" · "+money(newTrade.value,"USD")+" · Gerçek emir gönderilmedi."});
  savePaperAccount();
  assistedDraft = null;
  $("#approve-draft").classList.add("hidden");
  $("#paper-message").textContent = `Sanal ${side === "buy" ? "alım" : "satım"} simülasyonu kaydedildi. Gerçek emir gönderilmedi.`;
  renderPaper();
}

function monitorPaperStops() {
  if (!["paper", "assisted"].includes(tradingMode) || paperAccount.positions.length === 0) return;
  const quotes=matchingPaperQuotes();
  for(const position of paperAccount.positions){
    const quote=quotes.find(item=>item.symbol===position.symbol);
    if(!quote)continue;
    const stop=position.averageEntry*(1-riskSettings.stopLossPercent/100);
    watchLongLevels({scope:"local-paper",sessionId:"manual",symbol:position.symbol,price:quote.price,stop,capturedAt:quote.capturedAt});
  }
  const { account, triggered } = triggerPaperStops({ account: paperAccount, quotes, settings: riskSettings });
  if (!triggered.length) return;
  paperAccount = account;
  savePaperAccount();
  renderPaper();
  for(const trade of triggered)publishTradeAlert({id:"local-stop/"+trade.at+"/"+trade.symbol,level:"risk",
    title:"Paper stop tetiklendi",body:trade.symbol+" · "+trade.quantity+" adet sanal pozisyon $"+
      trade.price.toFixed(2)+" seviyesinde kapatıldı. Gerçek hesap etkilenmedi."});
  showToast(`Stop eşiğine ulaşan ${triggered.length} sanal pozisyon kapatıldı.`);
}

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
  $("#positions-caption").textContent = positions.length ? `${positions.length} yakalanan satır · ${new Date(snapshot.capturedAt).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : "Atlas tablo yakalaması bekleniyor";

  if (!positions.length) {
    $("#positions-body").innerHTML = '<tr class="empty-row"><td colspan="6">Atlas\'a bağlandığında görünür pozisyonlar burada listelenecek.</td></tr>';
    $("#chart-empty strong").textContent = "Henüz Atlas verisi alınmadı";
    $("#chart-empty span").textContent = "Bağlandıktan sonra görünür pozisyon dağılımı burada gösterilir.";
    $("#chart-empty").classList.remove("hidden");
    $("#chart-wrap").classList.add("hidden");
    return;
  }
  $("#positions-body").innerHTML = positions.map(item => {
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

function renderCouncil() {
  const list = buildLocalCouncil({
    portfolio: currentData?.snapshot,
    portfolioConnected: Boolean(currentData?.connected),
    portfolioStale: Boolean(currentData?.stale),
    quotes: currentQuoteData?.snapshot,
    quotesConnected: Boolean(currentQuoteData?.connected),
    quotesStale: Boolean(currentQuoteData?.stale)
  });
  $("#council-results").innerHTML = list.map(item => `<article class="council-card"><span class="tag ${item.state.includes("eski") || item.state.includes("bekleniyor") ? "locked" : "neutral"}">${escapeHtml(item.state)}</span><h3>${escapeHtml(item.role)}</h3><p>${escapeHtml(item.detail)}</p></article>`).join("");
  $("#council-captured-at").textContent = currentData?.snapshot?.capturedAt
    ? `Portföy ekranı yerel okuma zamanı ${new Date(currentData.snapshot.capturedAt).toLocaleTimeString("tr-TR")}`
    : "Atlas verisi henüz alınmadı";
  const proposal = buildPaperStrategyProposal({
    quotes: currentQuoteData?.snapshot,
    quotesConnected: Boolean(currentQuoteData?.connected),
    quotesStale: Boolean(currentQuoteData?.stale),
    ...riskSettings
  });
  $("#strategy-state").textContent = activePaperStrategy?.id === proposal.id ? "Paper'a uygulandı · giriş beklemede" : proposal.state;
  $("#strategy-entry").textContent = proposal.entryPolicy;
  $("#strategy-risk").textContent = proposal.riskPolicy;
  $("#strategy-rationale").textContent = proposal.rationale;
  $("#apply-strategy").textContent = activePaperStrategy?.id === proposal.id ? "Plan Paper modunda" : "Paper planını uygula";
  $("#apply-strategy").disabled = activePaperStrategy?.id === proposal.id;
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
    renderPaper();
    renderCouncil();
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
    monitorPaperStops();
    renderPaper();
    renderCouncil();
  } catch {
    setConnection({ connected: false }, null);
    renderPositions(null);
    currentData = null;
    currentQuoteData = null;
    renderWatchlist();
    renderPaper();
    renderCouncil();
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

const watchHistory = new Map();
let historyQueue = [];
let runningHistory = 0;

function requestWatchHistory(entry, key) {
  if (demoMode || watchHistory.get(key)?.expires > Date.now()) return;
  watchHistory.set(key, { expires: Infinity });
  historyQueue.push({ entry, key });
  drainHistoryQueue();
}

function drainHistoryQueue() {
  while (runningHistory < 4 && historyQueue.length) {
    const { entry, key } = historyQueue.shift();
    runningHistory++;
    const query = new URLSearchParams({ symbol: entry.symbol, market: entry.market });
    fetch(`/api/market/history?${query}`)
      .then(response => response.ok ? response.json() : null)
      .catch(() => null)
      .then(data => {
        watchHistory.set(key, { data, expires: Date.now() + (data ? 300000 : 30000) });
        runningHistory--;
        drainHistoryQueue();
        renderWatchlist();
      });
  }
}

function renderWatchlist() {
  const items = getWatchlist();
  const atlasQuotes = demoMode || !currentQuoteData?.connected || currentQuoteData.stale ? [] : currentQuoteData?.snapshot?.quotes || [];
  const atlasEntries = atlasQuotes.flatMap(quote => {
    const market = quote.market || (quote.currency === "USD" ? "US" : quote.currency === "TRY" ? "BIST" : null);
    if (!market || items.some(item => item.symbol === quote.symbol && item.market === market)) return [];
    return [{ symbol: quote.symbol, market, assetType: "OTHER", atlasQuote: quote }];
  });
  const displayedItems = [...items, ...atlasEntries];
  const positions = currentData?.connected && !currentData.stale ? currentData?.snapshot?.positions || [] : [];
  const hasSnapshot = Array.isArray(currentData?.snapshot?.positions);
  const marketLabels = { US: "ABD", BIST: "BIST" };
  const typeLabels = { ETF: "ETF", STOCK: "Hisse", OTHER: "Diğer" };
  const template = items.length ? "" : '<div class="watch-item"><span class="watch-meta">Kayıtlı sembol yok. Yukarıdaki formdan ekleyebilir veya örnek listeyi yükleyebilirsin.</span><button class="button" data-watch-template>SOXL ve SOXS örneğini ekle</button></div>';
  $("#watchlist-items").innerHTML = template + displayedItems.map(entry => {
    const inPositions = positions.some(position => position.symbol === entry.symbol);
    const status = demoMode ? (inPositions ? "Demo portföyünde" : "Demo veride yok") : hasSnapshot ? (inPositions ? "Portföyde" : "Pozisyon listesinde yok") : "Atlas verisi bekleniyor";
    const key = `${entry.market}:${entry.symbol}`;
    const quoteState = entry.atlasQuote ? { quote: entry.atlasQuote } : matchWatchlistQuote(entry, items, atlasQuotes);
    const positionQuote = !demoMode && !quoteState?.quote && quoteState?.status !== "ambiguous" ? quoteFromPosition(entry, positions) : null;
    requestWatchHistory(entry, key);
    const history = watchHistory.get(key)?.data;
    const quote = quoteState?.quote || positionQuote;
    let quoteMarkup = "";
    let periodMarkup = "";
    if (quote) {
      const isPositionQuote = Boolean(positionQuote && !quoteState?.quote);
      const dataState = isPositionQuote ? currentData : currentQuoteData;
      const age = dataState?.ageMs;
      const ageLabel = age == null ? "okuma zamanı bilinmiyor" : age < 1000 ? "az önce okundu" : `${Math.floor(age / 1000)} sn önce okundu`;
      const freshness = dataState?.stale ? `Eski Atlas ekranı · ${ageLabel}` : `${isPositionQuote ? "Atlas portföyü" : "Atlas takip listesi"} · ${ageLabel}`;
      const returns = quotePeriodReturns(quote);
      const daily = returns["1D"];
      const dailyMarkup = Number.isFinite(daily) ? `<span class="return-pill ${daily >= 0 ? "return-pos" : "return-neg"}">${daily >= 0 ? "+" : "−"}${Math.abs(daily).toFixed(2)}%</span>` : "";
      quoteMarkup = `<span class="watch-quote"><strong>${money(quote.price, quote.currency)} ${dailyMarkup}</strong><small class="${dataState?.stale ? "stale" : ""}">${freshness}</small></span>`;

    } else if (!demoMode) {
      quoteMarkup = `<span class="watch-quote empty">${quoteState?.status === "ambiguous" ? "Piyasa eşleşmesi belirsiz" : "Atlas görünür fiyatı bekleniyor"}</span>`;
    }
    if (history) {
      const returns = quote ? returnsFromAtlas(quote, history) : quotePeriodReturns(history);
      periodMarkup = `<span class="watch-performance">${PERFORMANCE_PERIODS.map(period => { const value = returns[period.id]; return `<span class="performance-value ${Number.isFinite(value) ? value >= 0 ? "return-pos" : "return-neg" : "unavailable"}" title="${period.title}"><small>${period.label}</small><b>${Number.isFinite(value) ? `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(2)}%` : "—"}</b></span>`; }).join("")}</span>`;
      periodMarkup += `<span class="watch-meta">${quote ? "Atlas fiyatı / Yahoo geçmiş kapanışları" : "Yahoo Finance · günlük geçmiş"} · ${escapeHtml(history.asOf.slice(0, 10))}</span>`;
    } else {
      const returns = quotePeriodReturns(quote);
      periodMarkup = `<span class="watch-performance">${PERFORMANCE_PERIODS.map(period => { const value = returns[period.id]; return `<span class="performance-value ${Number.isFinite(value) ? value >= 0 ? "return-pos" : "return-neg" : "unavailable"}" title="${period.title}"><small>${period.label}</small><b>${Number.isFinite(value) ? `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(2)}%` : "—"}</b></span>`; }).join("")}</span>`;
    }
    return `<div class="watch-item"><span class="watch-symbol">${escapeHtml(entry.symbol)}</span><span class="watch-meta">${marketLabels[entry.market]} · ${status}</span><span class="watch-type">${typeLabels[entry.assetType]}</span>${entry.atlasQuote ? "" : `<button class="remove-symbol" data-remove="${escapeHtml(key)}" aria-label="${escapeHtml(entry.symbol)} sembolünü çıkar">×</button>`}${quoteMarkup}${periodMarkup}</div>`;
  }).join("");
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
  if (event.target.closest("[data-watch-template]") && !getWatchlist().length) {
    saveWatchlist(["SOXL", "SOXS"].map(symbol => ({ symbol, market: "US", assetType: "ETF" })));
    return;
  }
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
$("#apply-strategy").addEventListener("click", () => {
  const proposal = buildPaperStrategyProposal({
    quotes: currentQuoteData?.snapshot,
    quotesConnected: Boolean(currentQuoteData?.connected),
    quotesStale: Boolean(currentQuoteData?.stale),
    ...riskSettings
  });
  activePaperStrategy = { ...proposal, appliedAt: new Date().toISOString() };
  localStorage.setItem("atlas-paper-strategy", JSON.stringify(activePaperStrategy));
  tradingMode = "paper";
  localStorage.setItem("atlas-trading-mode", JSON.stringify(tradingMode));
  renderPaper();
  renderCouncil();
  $("#paper-message").textContent = "SOXL Paper bekleme planı uygulandı. Kotasyon ve trend geçmişi doğrulanmadığı için sanal emir açılmadı.";
  showToast("Paper bekleme planı etkin. Emir gönderilmedi.");
});

$("#trading-mode").addEventListener("change", event => {
  tradingMode = event.target.value;
  localStorage.setItem("atlas-trading-mode", JSON.stringify(tradingMode));
  assistedDraft = null;
  $("#approve-draft").classList.add("hidden");
  $("#paper-message").textContent = tradingMode === "live" ? "Canlı yürütme kilitli. Hiçbir aracı kurum bağlantısı veya emir API'si yok." : "";
  renderPaper();
});

$("#save-risk").addEventListener("click", async () => {
  try {
    const next = normalizeRiskSettings({
      capital: Number($("#risk-capital").value),
      maxOrderValue: Number($("#risk-order-limit").value),
      maxDailyLossPercent: Number($("#risk-daily-loss").value),
      stopLossPercent: Number($("#risk-stop-loss").value)
    });
    const balance = Math.round((paperAccount.cash + next.capital - riskSettings.capital) * 100) / 100;
    if (balance < 0) throw new Error("Sermaye düşüşü mevcut sanal nakdi aşamaz. Önce pozisyonları kapat veya sanal hesabı sıfırla.");
    paperAccount.cash = balance;
    riskSettings = next;
    riskFormDirty = false;
    localStorage.setItem("atlas-risk-settings", JSON.stringify(riskSettings));
    savePaperAccount();
    renderPaper();
    try {
      const response = await fetch("/api/multi-asset-paper/configure", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ risk: riskSettings }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Çoklu paper hesabı güncellenemedi");
      $("#paper-message").textContent = "Dashboard ve kapalı çoklu paper hesabının risk sınırları güncellendi.";
      showToast("Kullanıcı risk ayarları kaydedildi.");
    } catch (error) {
      $("#paper-message").textContent = "Dashboard risk ayarları kaydedildi. Çoklu paper hesabı güncellenemedi: " + error.message;
      showToast("Dashboard risk ayarları kaydedildi.");
    }
  } catch (error) { $("#paper-message").textContent = error.message; }
});

document.querySelectorAll("#risk-capital,#risk-order-limit,#risk-daily-loss,#risk-stop-loss").forEach(input => input.addEventListener("input", () => { riskFormDirty = true; }));

$("#paper-symbol").addEventListener("change", updatePaperQuote);
$("#paper-side").addEventListener("change", () => { assistedDraft = null; $("#approve-draft").classList.add("hidden"); });
$("#paper-order-form").addEventListener("submit", event => {
  event.preventDefault();
  if (tradingMode !== "paper") return;
  try { acceptPaperAction(); }
  catch (error) { $("#paper-message").textContent = error.message; }
});

$("#draft-button").addEventListener("click", () => {
  const side = $("#paper-side").value;
  const symbol = $("#paper-symbol").value;
  const quantity = Number($("#paper-quantity").value);
  const price = paperPrice(symbol);
  const result = evaluatePaperOrder({ side, symbol, quantity, price, account: paperAccount, settings: riskSettings, dailyLoss: currentDailyLoss() });
  if (!result.allowed) { $("#paper-message").textContent = result.errors.join(". "); return; }
  assistedDraft = { side, symbol, quantity, price };
  $("#paper-message").textContent = `Taslak ${side} ${quantity} ${symbol} · ${money(result.orderValue, "USD")}. Ayrı onayın sanal simülasyonu kaydeder.`;
  $("#approve-draft").classList.remove("hidden");
});

$("#approve-draft").addEventListener("click", () => {
  if (!assistedDraft || tradingMode !== "assisted") return;
  if (paperPrice(assistedDraft.symbol) !== assistedDraft.price) {
    assistedDraft = null;
    $("#approve-draft").classList.add("hidden");
    $("#paper-message").textContent = "Fiyat taslak sonrası değişti. Yeni bir taslak oluştur.";
    return;
  }
  try { acceptPaperAction(); }
  catch (error) { $("#paper-message").textContent = error.message; }
});

$("#reset-paper").addEventListener("click", () => {
  if (!window.confirm("Sanal hesap bakiyesini, pozisyonlarını ve işlem geçmişini sıfırlamak istiyor musun?")) return;
  paperAccount = createPaperAccount(riskSettings);
  savePaperAccount();
  $("#paper-message").textContent = "Sanal hesap sıfırlandı. Gerçek hesap etkilenmedi.";
  renderPaper();
});

document.querySelectorAll("[data-view], [data-view-link]").forEach(link => link.addEventListener("click", event => {
  event.preventDefault();
  const view = link.dataset.view || link.dataset.viewLink;
  if (view === "portfolio") $("#positions-panel").scrollIntoView({ behavior: "smooth" });
  else if (view === "watchlist") $(".watchlist-panel").scrollIntoView({ behavior: "smooth" });
  else if (view === "daily-swing") $("#daily-swing").scrollIntoView({ behavior: "smooth" });
  else if (view === "paper") $("#paper-panel").scrollIntoView({ behavior: "smooth" });
  else if (view === "council") { $("#research-panel").scrollIntoView({ behavior: "smooth" }); renderCouncil(); }
  else if (view !== "overview") showToast(`${link.textContent.trim()} bölümü sonraki geliştirme aşamasında.`);
  document.querySelectorAll(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.view === view));
  $("#crumb-current").textContent = link.textContent.trim();
}));

initTradeAlerts();
renderWatchlist();
renderPaper();
renderCouncil();
$("#date-label").textContent = new Intl.DateTimeFormat("tr-TR", { dateStyle: "full" }).format(new Date()).toLocaleUpperCase("tr-TR");
refresh();
setInterval(() => { if (!demoMode) refresh(); }, 2500);
