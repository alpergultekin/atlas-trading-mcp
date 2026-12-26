import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dashboard = path.join(root, "apps/dashboard");
const serverPath = path.join(root, "apps/core/local-server.mjs");

async function readDashboard(name) {
  return fs.readFile(path.join(dashboard, name), "utf8");
}

async function availablePort() {
  const listener = net.createServer();
  await new Promise((resolve, reject) => listener.listen(0, "127.0.0.1", resolve).once("error", reject));
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}

async function waitForServer(url, child) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    if (child.exitCode !== null) throw new Error("Local server exited before responding");
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Local server did not become ready");
}

test("dashboard uses three tabs, a settings drawer, and no sidebar", async () => {
  const html = await readDashboard("index.html");
  assert.equal(html.includes('class="sidebar"'), false);
  assert.equal(html.includes("Fırsat Tarayıcı"), false);
  assert.equal(html.includes("Bildirimler"), false);
  assert.equal(html.includes("Yardım"), false);
  assert.equal(html.includes("•••"), false);
  assert.equal(html.includes("Atlas'a bağlan"), false);
  assert.equal(html.includes("Otomatik gerçek emir"), false);
  assert.match(html, /id="tab-bot"[^>]*>Bot</);
  assert.match(html, /id="tab-performance"[^>]*>Performans</);
  assert.match(html, /id="settings-open"/);
  assert.match(html, /id="settings-drawer"/);
  assert.match(html, /id="kill-switch"/);
  assert.match(html, /CANLI · kilitli/);
  assert.match(html, /PAPER/);
  assert.equal((html.match(/data-tab="/g) || []).length, 3);
  assert.match(html, /id="tab-crypto"[^>]*>Kripto</);
  assert.match(html, /Aday Hisseler \(Araştırma\)/);
  assert.match(html, /Gün Sonu İnceleme \(Post-Mortem\)/);
  assert.match(html, /id="risk-consecutive"/);
  assert.match(html, /id="risk-riskoff"/);
  assert.match(html, /Mod Seçici/);
  assert.match(html, /Karar Akışı \(Tarama → Sinyal → Risk Kapısı\)/);
  assert.match(html, /value="swing"/);
  assert.match(html, /Endeks \/ ETF/);
  assert.match(html, /id="bot-cycle"/);
  assert.match(html, /id="pipeline-conviction"/);
  assert.match(html, /Skor Eşiği/);
  assert.match(html, /Geçen Filtreler/);
  assert.match(html, /Açık Pozisyon/);
  assert.match(html, /id="risk-min-score"/);
  assert.match(html, /id="risk-max-concurrent"/);
  assert.match(html, /Minimum Skor Eşiği/);
  assert.match(html, /1 = Tek Pozisyon/);
  assert.match(html, /id="risk-conviction-stop"/);
  assert.match(html, /id="risk-per-trade"/);
  assert.match(html, /id="weight-trend"/);
  assert.match(html, /id="weight-fundamentals"/);
  assert.match(html, /id="weight-news"/);
  assert.match(html, /Conviction Stop-Loss/);
  assert.match(html, /İşlem Başı Risk/);
  assert.match(html, /id="pipeline-neden"/);
  assert.match(html, /Sabah Özeti/);
  assert.match(html, /id="morning-brief-card"/);
  assert.match(html, /id="risk-nightly"/);
  assert.match(html, /id="risk-conviction-enabled"/);
  assert.match(html, /Conviction katmanı/);
  assert.match(html, /id="pipeline-conviction-state"/);
  assert.match(html, /id="start-guide"/);
  assert.match(html, /Buradan başla/);
  assert.match(html, /Modu seç/);
  assert.match(html, /Riski ayarla/);
  assert.match(html, /Taramayı çalıştır/);
  assert.match(html, /Karar Akışı'nı oku/);
  assert.match(html, /id="start-guide-dismiss"/);
  assert.match(html, /id="conviction-toggle-hint"/);
  assert.match(html, /kendi orijinal kurallarıyla bağımsız çalışır/);
  assert.match(html, /id="pipeline-scan-hint"/);
  assert.match(html, /sıcak adaylar canlı izlenir|ABD evreni/);
  assert.match(html, /id="pipeline-signal-hint"/);
  assert.match(html, /id="pipeline-gate-hint"/);
  assert.match(html, /id="risk-extended-hours"/);
  assert.match(html, /Uzatılmış saatler \(24\/5\)/);
  assert.match(html, /Yürütme Modu/);
  assert.match(html, /Tarayıcı Dry-Run/);
  assert.match(html, /Tarayıcı Canlı \(Otomatik\)/);
  assert.match(html, /Canlı Tarayıcı Güvenlik Limitleri/);
  assert.match(html, /Maks\. Canlı Alım \(\$\)/);
  assert.match(html, /Günlük Maks\. Canlı Alım/);
  assert.match(html, /Maks\. Fiyat Sapması \(\%\)/);
  assert.match(html, /Midas Atlas DOM Kalibrasyonu/);
  assert.match(html, /Dry-Run Test Emri Gönder/);
  assert.match(html, /id="sleeve-execution-mode"/);
  assert.match(html, /id="dom-calibration-card"/);
  assert.match(html, /id="extended-hours-hint"/);
  assert.match(html, /id="pipeline-data-source"/);
  assert.match(html, /id="pipeline-session-phase"/);
  assert.match(html, /Yahoo 24\/5/);
  assert.match(html, /id="mode-explanation"/);
  assert.match(html, /Çok günlük trend ve geri çekilme/);
  assert.match(html, /Sıkışma sonrası zirve kırılımı/);
  assert.match(html, /id="conviction-settings"/);
  assert.match(html, /pipeline-score-wrap/);
  assert.match(html, /Paper Backtest \(Aynı Motor\)/);
  assert.match(html, /id="backtest-card"/);
  assert.match(html, /id="backtest-run"/);
  assert.match(html, /id="backtest-summary"/);
  assert.match(html, /id="reset-paper"/);
  assert.match(html, /Paper bakiyesini sıfırla/);
});

test("dashboard removes dead controls and keeps readable empty states", async () => {
  const html = await readDashboard("index.html");
  const app = await readDashboard("app.js");
  assert.equal(html.includes("disabled>1H"), false);
  assert.equal(html.includes("1Y"), false);
  assert.match(html, /id="compare-period-24h"/);
  assert.match(html, /id="compare-period-1d"/);
  assert.match(html, /id="compare-period-1w"/);
  assert.match(html, /id="compare-period-1m"/);
  assert.match(html, /id="compare-period-since-cost"/);
  assert.match(html, />24s</);
  assert.match(html, />1G</);
  assert.match(html, />1H</);
  assert.match(html, />1A</);
  assert.match(html, />Maliyet</);
  assert.equal(app.includes("···"), false);
  assert.match(html, /Açık paper pozisyon yok/);
  assert.match(html, /Henüz karar yok/);
  assert.match(html, /Atlas bağlantısı kapalı/);
  assert.equal(html.includes("Yakında"), false);
  assert.match(html, /Trend takibi/);
  assert.match(html, /Agresif Trend & Momentum/);
  assert.match(html, /Yüksek risk · sık işlem/);
  assert.match(html, /id="sleeve-mode"/);
  assert.match(html, /value="aggressive_momentum"/);
  assert.match(html, /Paralel Kovalar/);
  assert.match(html, /id="sleeve-add"/);
  assert.match(html, /\+ Kova Ekle/);
  assert.match(html, /id="sleeve-add-form"/);
  assert.match(html, /id="sleeve-performance-card"/);
  assert.match(html, /Kova karşılaştırması/);
  assert.match(html, /id="portfolio-comparison-card"/);
  assert.match(html, /Bot vs Mevcut Portföy/);
  assert.match(html, /id="compare-period-label"/);
  assert.match(html, /Maliyet bazlı/);
  assert.match(html, /Tüm kovalar/);
  assert.match(html, /Fark \(Bot − Portföy\)/);
  assert.match(html, /Mevcut USD Portföyün/);
  assert.match(html, /Bot Toplamı/);
  assert.match(html, /id="compare-highlights"/);
  assert.match(html, /Mevcut portföy verisi bekleniyor/);
  assert.match(html, /Midas Atlas portföy tablosunu Atlas Connect ile bağla/);
});

test("dashboard typography never declares a font size below 13px", async () => {
  const css = await readDashboard("styles.css");
  const html = await readDashboard("index.html");
  const scripts = await Promise.all(["app.js", "daily-swing-ui.js", "research-ui.js", "notifications.mjs", "watchlist.mjs"].map(readDashboard));
  const tooSmall = /font-size:\s*(?:[0-9]|1[0-2])(?:\.[0-9]+)?px/i;
  const fontShorthand = /font:[^;}]*\s(?:[0-9]|1[0-2])(?:\.[0-9]+)?px/i;
  assert.equal(tooSmall.test(css), false, css.match(tooSmall)?.[0]);
  assert.equal(fontShorthand.test(css), false, css.match(fontShorthand)?.[0]);
  assert.equal(/font-size:\s*0(?:px)?\b/.test(css), false);
  for (const source of [html, ...scripts]) {
    assert.equal(tooSmall.test(source), false);
    assert.equal(/font-size:\s*0(?:px)?\b/.test(source), false);
  }
  assert.match(css, /font:\s*15px/);
  assert.match(css, /\.metric strong[\s\S]*font-size:\s*26px/);
});

test("dashboard wires new bot APIs and keeps v0.2.7 fallbacks", async () => {
  const app = await readDashboard("app.js");
  for (const endpoint of [
    "/api/risk-policy",
    "/api/bot/status",
    "/api/bot/performance",
    "/api/bot/kill-switch",
    "/api/bot/kill",
    "/api/bot/decisions",
    "/api/bot/mode",
    "/api/bot/cycle",
    "/api/bot/reset-paper",
    "/api/paper/ledger",
    "/api/bot/ledger",
    "/api/atlas/snapshot",
    "/api/atlas/quotes",
    "/api/multi-asset-paper/status",
    "/api/multi-asset-paper/start",
    "/api/multi-asset-paper/stop",
    "/api/atlas/order-panel-schema",
    "/api/atlas/orders",
    "/api/atlas/orders/test-dry-run"
  ]) {
    assert.equal(app.includes(endpoint), true, endpoint);
  }
  assert.equal(app.includes("atlas-risk-settings"), false);
  assert.match(app, /Kill Switch/);
  assert.match(app, /convictionEnabled/);
  assert.match(app, /extendedHoursEnabled/);
  assert.match(app, /Yahoo 24\/5|yahoo-extended/);
  assert.match(app, /Conviction kapalı — modlar kendi orijinal kurallarıyla bağımsız çalışıyor/);
  assert.match(app, /syncConvictionSettings/);
  assert.match(app, /MODE_DESCRIPTIONS/);
  assert.match(app, /Çok günlük \(1d\) trend ve geri çekilme fırsatlarını takip eder/);
  assert.match(app, /Fiyat sıkışması sonrası 20\/50 günlük zirveyi yüksek hacimle kıran hisseleri arar/);
  assert.match(app, /SPY, QQQ, SMH gibi geniş piyasa ve sektör ETF'lerinde görece güçlü olanı seçer/);
  assert.match(app, /5 dakikalık mumlarda açılış kırılımı \(ORB\) ve gün içi ortalama dönüş fırsatlarını tarar/);
  assert.match(app, /5 dakikalık güçlü fiyat ivmesi ve hacim artışıyla kısa vadeli hareketleri yakalar/);
  assert.match(app, /Çok haftalık EMA50\/EMA200 trendini ve 20 günlük kırılımı izler/);
  assert.match(app, /5 dakikalık kısa ivme ve yükselen trendle birden fazla pozisyonu sık çevirir/);
  assert.match(app, /aggressive_momentum/);
  assert.match(app, /\/api\/bot\/sleeves/);
  assert.match(app, /sleeve-1|activeSleeveId/);
  assert.match(app, /Atlas kotasyonu \$\{ageSec\} sn önce güncellendi/);
  assert.match(app, /risk-min-score/);
  assert.match(app, /input.disabled = !on/);
  assert.match(app, /scanEmptyReason|scanReason/);
  assert.match(app, /0 aday tarandı|screenedCount === 0/);
  assert.match(app, /funnelSummary/);
  assert.match(app, /Portföy/);
  assert.match(app, /item\.neden|neden/);
  assert.match(app, /portfolio-badge/);
  assert.match(app, /atlas-start-guide-dismissed/);
  assert.match(app, /status !== 404/);
  assert.match(app, /reset-paper/);
  assert.match(app, /Açık paper pozisyonları ve işlem geçmişi temizlenip bakiye mevcut sermaye ile sıfırlansın mı\?/);
  const performance = await readDashboard("daily-swing-ui.js");
  assert.equal(performance.includes("/api/research/candidates"), true);
  assert.equal(performance.includes("/api/bot/postmortem"), true);
  assert.equal(performance.includes("/api/research/morning-brief"), true);
  assert.equal(performance.includes("/api/bot/backtest"), true);
  assert.equal(performance.includes("portfolioComparison"), true);
  assert.equal(performance.includes("compare-period-24h"), true);
  assert.equal(performance.includes("compare-scope-total"), false);
  assert.match(performance, /Ortak semboller/);
  assert.match(performance, /Tüm kovalar/);
  assert.match(performance, /periodLabel/);
  assert.match(performance, /periodReturnPct/);
  assert.match(performance, /En çok yükselen/);
  assert.match(app, /\/api\/bot\/performance\?period=/);
  assert.match(app, /setComparePeriod/);
});

test("settings drawer keeps dirty live guardrail and sleeve inputs across background refresh", async () => {
  const app = await readDashboard("app.js");
  assert.match(app, /settingsSleeveDirty/);
  assert.match(app, /liveGuardrailsDirty/);
  assert.match(app, /shouldSyncSettingsSleeveForm/);
  assert.match(app, /shouldSyncLiveGuardrailForm/);
  assert.match(app, /bindSettingsFormDirtyTracking/);
  assert.match(app, /if \(shouldSyncSettingsSleeveForm\(\)\) populateSettingsSleeveForm\(\)/);
  assert.match(app, /if \(shouldSyncLiveGuardrailForm\(\)\) populateLiveGuardrailForm\(\)/);
  assert.equal(app.includes('if ($("#sleeve-execution-mode") && sleeve) $("#sleeve-execution-mode").value = sleeve.executionMode || "paper";'), false);
  assert.equal(app.includes('document.activeElement !== $("#live-max-order")'), false);
  assert.match(app, /requestSleeveFormSync\(\)/);
  assert.match(app, /requestLiveGuardrailSync\(\)/);
  assert.match(app, /state\.policy = \{ \.\.\.state\.policy, \.\.\.savedPolicy/);
  assert.match(app, /result\.data\?\.policy \|\| result\.data \|\| state\.policy/);
  assert.match(app, /executionMode: \$\("#sleeve-execution-mode"\)\?\.value \|\| "paper"/);
  assert.match(app, /if \(Array\.isArray\(result\.data\?\.sleeves\)\) state\.sleeves = result\.data\.sleeves/);
  const saveGuardrails = app.slice(app.indexOf('$("#save-live-guardrails")'));
  assert.ok(saveGuardrails.indexOf("savedPolicy") < saveGuardrails.indexOf("await refresh()"));
  assert.match(app, /function openSettings\(\) \{[\s\S]*requestSleeveFormSync\(\);[\s\S]*requestLiveGuardrailSync\(\);/);
  assert.match(app, /setInterval\(refresh, 2500\)/);
});

test("local server serves the minimal dashboard shell", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "atlas-dashboard-"));
  const port = await availablePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, PORT: String(port), ATLAS_TRADING_HOME: directory };
  const child = spawn(process.execPath, [serverPath], { env, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await waitForServer(url, child);
    const page = await fetch(`${url}/`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /id="tab-bot"/);
    assert.match(html, /id="kill-switch"/);
    assert.equal(html.includes("sidebar"), false);
    const css = await fetch(`${url}/styles.css`);
    assert.equal(css.status, 200);
    const missingBot = await fetch(`${url}/api/bot/status`);
    assert.equal([200, 404].includes(missingBot.status), true);
    const snapshot = await fetch(`${url}/api/atlas/snapshot`);
    assert.equal(snapshot.status, 200);
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = new Promise(resolve => child.once("close", resolve));
      child.kill("SIGTERM");
      await closed;
    }
    await fs.rm(directory, { recursive: true, force: true });
  }
});
