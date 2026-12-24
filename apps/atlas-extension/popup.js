const connectButton = document.querySelector("#connect");
const probeButton = document.querySelector("#probe");
const stopButton = document.querySelector("#stop");
const statusLight = document.querySelector("#status-light");
const statusLabel = document.querySelector("#status-label");
const statusDetail = document.querySelector("#status-detail");

const labels = {
  idle: ["Bağlantı kapalı", "Veri yakalama, sen başlatana kadar çalışmaz."],
  connecting: ["Bağlanıyor", "Atlas'ta görünür pozisyon tablosu veya takip listesi modülü bekleniyor."],
  connected: ["Yerel bağlantı aktif", "Yakalanan görünür Atlas verisi yerel uygulamaya aktarıldı."],
  stopped: ["Durduruldu", "Veri yakalama kapatıldı."],
  disconnected: ["Yerel bağlantı yok", "Native Messaging host'u kurulu değil veya kapandı."],
  error: ["Bağlantı hatası", "Ayrıntı için yerel host kurulumunu ve Atlas sayfasını kontrol et."],
  "no-table": ["Görünür veri bulunamadı", "Pozisyon tablosunu aç veya takip listesi modülüne enstrüman ekle."]
};

function renderStatus(value) {
  const [label, defaultDetail] = labels[value?.status] || labels.idle;
  statusLabel.textContent = label;
  statusDetail.textContent = value?.detail || defaultDetail;
  statusLight.className = value?.status === "connected" ? "live" : value?.status === "error" || value?.status === "disconnected" ? "error" : "";
}

chrome.storage.local.get("bridgeStatus", result => renderStatus(result.bridgeStatus));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.bridgeStatus) renderStatus(changes.bridgeStatus.newValue);
});

connectButton.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("https://atlas.getmidas.com/")) {
    renderStatus({ status: "error", detail: "Önce bu pencerede Atlas dashboard'u aç." });
    return;
  }
  connectButton.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "atlas:start", tabId: tab.id });
    if (!result?.ok) throw new Error(result?.error || "Bağlantı başlatılamadı");
  } catch (error) {
    renderStatus({ status: "error", detail: error?.message || "Bağlantı başlatılamadı" });
  } finally {
    connectButton.disabled = false;
  }
});

probeButton?.addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !tab.url?.startsWith("https://atlas.getmidas.com/")) {
    renderStatus({ status: "error", detail: "Önce bu pencerede Atlas dashboard'u aç." });
    return;
  }
  probeButton.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ type: "atlas:probe-order-panel", tabId: tab.id });
    if (!result?.ok) throw new Error(result?.error || "Al/Sat paneli taranamadı");
    const found = Number(result.detectedCount);
    const total = Number(result.selectorTotal) || 7;
    const detail = Number.isFinite(found)
      ? `Al/Sat paneli tarandı (${found}/${total} seçici bulundu). Hiçbir emir düğmesine basılmadı.`
      : "Al/Sat paneli tarandı. Hiçbir emir düğmesine basılmadı.";
    renderStatus({ status: "connected", detail });
  } catch (error) {
    renderStatus({ status: "error", detail: error?.message || "Al/Sat paneli taranamadı" });
  } finally {
    probeButton.disabled = false;
  }
});

stopButton.addEventListener("click", async () => {
  await chrome.runtime.sendMessage({ type: "atlas:stop" }).catch(() => {});
  renderStatus({ status: "stopped" });
});
