const $ = selector => document.querySelector(selector);
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const number = (value, digits = 2) => value.toLocaleString("tr-TR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const money = value => Number.isFinite(value) ? `${value < 0 ? "−" : ""}$${number(Math.abs(value))}` : "—";
const price = value => Number.isFinite(value) ? `$${number(value, value >= 1 ? 2 : 5)}` : "—";
const percent = value => `${value < 0 ? "−" : "+"}%${number(Math.abs(value), 1)}`;
const when = value => value ? new Date(value).toLocaleString("tr-TR", { dateStyle: "short", timeStyle: "short" }) : "—";
const DRY_RUN_STATUS = { pending: "Bekliyor", claimed: "Dolduruluyor", dry_run_ok: "Tamam", rejected: "Reddedildi", expired: "Süresi doldu", canceled: "İptal" };
let current = null;
let busy = false;

async function call(operation, body) {
  const response = await fetch(`/api/crypto/${operation}`, body === undefined ? {} :
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "İşlem tamamlanamadı");
  return result;
}

function rows(target, items, columns, empty) {
  $(target).innerHTML = items.length ? items.map(item => `<tr>${columns(item).map(cell => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`).join("")
    : `<tr><td colspan="6" class="empty-state">${escapeHtml(empty)}</td></tr>`;
}

function render(data) {
  const first = !current;
  current = data;
  const { ledger } = data;
  const change = (ledger.equity / ledger.capital - 1) * 100;
  $("#crypto-state").textContent = `${data.running ? "Çalışıyor" : "Durdu"} · ${data.lastReason}`;
  $("#crypto-equity").textContent = money(ledger.equity);
  $("#crypto-change").textContent = percent(change);
  $("#crypto-cash").textContent = money(ledger.cash);
  $("#crypto-drawdown").textContent = `%${number(ledger.drawdownPercent, 1)}`;
  $("#crypto-start").disabled = data.running;
  $("#crypto-stop").disabled = !data.running;
  $("#crypto-stages").innerHTML = data.stages.map(stage => `<li><span class="badge ${stage.open ? "paper" : "locked"}">${escapeHtml(stage.label)}</span> ${escapeHtml(stage.note)}</li>`).join("");
  if (first) {
    $("#crypto-modes").innerHTML = data.modes.map(mode => `<label class="mode-option"><input type="radio" name="crypto-mode" value="${escapeHtml(mode.id)}"><span class="mode-copy"><span class="mode-name">${escapeHtml(mode.label)}</span><span class="mode-desc">${escapeHtml(mode.description)}</span><span class="mode-desc">${escapeHtml(mode.result)}</span></span></label>`).join("");
    $("#crypto-hold").textContent = data.comparison;
    $("#crypto-capital").value = data.capital;
    $("#crypto-stage").innerHTML = data.stages.filter(stage => stage.open).map(stage => `<option value="${escapeHtml(stage.id)}">${escapeHtml(stage.label)}</option>`).join("");
    $("#crypto-stage").value = data.stage;
    selectMode();
  }
  const need = data.forwardTest;
  $("#crypto-score-rule").textContent = `Yalnızca bu defterdeki sanal işlemler sayılır, geçmiş testi sayılmaz. Karar için en az ${need.trades} biten işlem ve ilk alıştan sonra ${need.days} gün gerekir. Kâr faktörü, kazançların zararlara oranıdır; ${number(need.profitFactor, 1)} altı geçemez.`;
  rows("#crypto-scorecard", data.scorecard, item => [item.label, item.trades, item.tradeDays,
    item.profitFactor == null ? "Zarar yok" : item.trades ? number(item.profitFactor) : "—", item.trades ? item.losingStreak : "—",
    item.verdict === "waiting" ? `Kayıt yetersiz · ${item.trades}/${need.trades} işlem, ${item.days}/${need.days} gün` : item.verdict === "passed" ? "Geçti" : "Geçemedi"], "");
  rows("#crypto-positions", ledger.positions, item => [item.symbol, number(item.quantity, 6), price(item.averageEntry), price(item.lastPrice),
    money((item.lastPrice - item.averageEntry) * item.quantity)], "Açık kripto pozisyonu yok.");
  rows("#crypto-trades", ledger.trades.slice(0, 20), item => [when(item.at), item.side === "buy" ? "Alış" : "Satış", item.symbol, price(item.price),
    item.side === "buy" ? "—" : money(item.realizedPnl), item.reason], "Henüz paper işlem yok.");
  $("#crypto-signal-note").textContent = `Bitcoin sert düşerken en az %5 düşen her coin, alınsa da alınmasa da yazılır. Kayıt ileride kuralları sınamak içindir, işlem kararını etkilemez. Toplam ${data.signals.total} kayıt, ${data.signals.bought} alım. Defteri sıfırlamak bu kaydı silmez.`;
  const outcome = value => value === undefined ? "Bekleniyor" : value === null ? "Fiyat bulunamadı" : percent(value);
  rows("#crypto-signals", data.signals.recent, item => [when(item.at), item.symbol, `${percent(item.change)} / ${percent(item.btcChange)}`,
    item.reason, outcome(item.after24h), outcome(item.low24h)], "Henüz panik sinyali görülmedi.");
  const coins = data.universe.join();
  if ($("#crypto-test-coin").dataset.coins !== coins) {
    $("#crypto-test-coin").innerHTML = data.universe.map(coin => `<option>${escapeHtml(coin)}</option>`).join("");
    $("#crypto-test-coin").dataset.coins = coins;
  }
  rows("#crypto-dry-runs", data.dryRuns, item => [when(item.createdAt), item.side === "buy" ? "Alış" : "Satış", item.symbol, money(item.notionalUsd),
    DRY_RUN_STATUS[item.status] || item.status, item.reason || "—"], "Henüz Dry-Run denemesi yok.");
  $("#crypto-meta").textContent = `${data.modes.find(mode => mode.id === data.mode).intraday ? "Piyasa dakikada bir kontrol edilir; bilgisayar ve yerel sunucu açık kalmalı." : `Karar günde bir kez, UTC gün kapanışından sonra verilir. Son karar: ${data.decidedFor || "yok"}.`} Fiyat: ${data.dataSource}, Atlas fiyatından farklı olabilir. Maliyet varsayımı: işlem başına %${number(data.feePercent)} komisyon ve %${number(data.spreadPercent)} fiyat farkı. Zirveden %${data.maxDrawdownPercent} düşüşte yeni alım durur.`;
}

function selectMode() {
  const input = document.querySelector(`input[name="crypto-mode"][value="${current.mode}"]`);
  if (input) input.checked = true;
}

async function act(operation, body = {}) {
  if (busy) return;
  busy = true;
  $("#crypto-message").textContent = "";
  try {
    render(await call(operation, body));
  } catch (error) {
    $("#crypto-message").textContent = error.message;
    if (current) selectMode();
  } finally {
    busy = false;
  }
}

async function refresh() {
  if (busy || $("#view-crypto").hidden) return;
  try {
    render(await call("status"));
  } catch {
    $("#crypto-state").textContent = "Kripto durumu alınamadı. Yerel sunucu çalışıyor mu?";
  }
}

$("#crypto-start").addEventListener("click", () => act("start"));
$("#crypto-stop").addEventListener("click", () => act("stop"));
$("#crypto-reset").addEventListener("click", () => {
  if (window.confirm("Kripto paper pozisyonları ve geçmişi silinsin mi?")) act("reset");
});
$("#crypto-form").addEventListener("submit", event => {
  event.preventDefault();
  act("configure", { mode: document.querySelector('input[name="crypto-mode"]:checked')?.value, capital: Number($("#crypto-capital").value), stage: $("#crypto-stage").value });
});
for (const side of ["buy", "sell"]) {
  $(`#crypto-test-${side}`).addEventListener("click", () => act("test-dry-run", { symbol: $("#crypto-test-coin").value, side }));
}
$("#tab-crypto").addEventListener("click", refresh);
setInterval(refresh, 5000);
refresh();
