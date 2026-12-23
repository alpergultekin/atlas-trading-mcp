const ATLAS_ORIGIN = "https://atlas.getmidas.com";

function step(trace, name, ok, detail) {
  trace.push({ step: name, ok, detail: String(detail || "").slice(0, 180) });
}

function reject(trace, reason) {
  return {
    status: "rejected",
    reason,
    neden: reason,
    trace,
    clickedSubmit: false,
    clickedConfirm: false
  };
}

export function parseVisiblePrice(value) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  const match = text.replace(",", ".").match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const price = Number(match[1]);
  return Number.isFinite(price) && price > 0 ? price : null;
}

export function slippagePercent(visiblePrice, expectedPrice) {
  if (!(visiblePrice > 0) || !(expectedPrice > 0)) return Number.POSITIVE_INFINITY;
  return Math.abs(visiblePrice - expectedPrice) / expectedPrice * 100;
}

export async function runBrowserOrder({ order, schema, adapter } = {}) {
  const trace = [];
  if (!order || !adapter) return reject(trace, "Tarayıcı emri veya sayfa bağdaştırıcısı yok");
  const selectors = schema?.selectors || {};

  const origin = adapter.origin?.() ?? adapter.origin;
  if (origin !== ATLAS_ORIGIN) {
    step(trace, "origin", false, "Sayfa kökeni Atlas değil");
    return reject(trace, "Sayfa kökeni https://atlas.getmidas.com değil · emir durduruldu");
  }
  step(trace, "origin", true, "Atlas kökeni doğrulandı");

  const visibleSymbol = String(await adapter.readText(selectors.symbolSelector) || "").toUpperCase();
  if (!visibleSymbol || !visibleSymbol.includes(String(order.symbol || "").toUpperCase())) {
    step(trace, "symbol", false, visibleSymbol || "sembol yok");
    return reject(trace, "Görünen sembol emir sembolü ile eşleşmiyor");
  }
  step(trace, "symbol", true, visibleSymbol);

  const sideSelector = order.side === "sell" ? selectors.sellTabSelector : selectors.buyTabSelector;
  if (!sideSelector || !(await adapter.exists(sideSelector))) {
    step(trace, "side", false, order.side === "sell" ? "Sat kontrolü yok" : "Al kontrolü yok");
    return reject(trace, order.side === "sell" ? "Sat kontrolü bulunamadı" : "Al kontrolü bulunamadı");
  }
  await adapter.click(sideSelector);
  step(trace, "side", true, order.side === "sell" ? "Sat seçildi" : "Al seçildi");

  if (!selectors.amountInputSelector || !(await adapter.exists(selectors.amountInputSelector))) {
    step(trace, "amount", false, "Tutar alanı yok");
    return reject(trace, "Tutar veya adet alanı bulunamadı");
  }
  const amountValue = order.quantity > 0 && !(order.notionalUsd > 0)
    ? String(order.quantity)
    : String(order.notionalUsd);
  await adapter.fill(selectors.amountInputSelector, amountValue);
  const readBack = String(await adapter.readValue(selectors.amountInputSelector) || "").replace(",", ".");
  if (!readBack || !readBack.includes(String(amountValue).replace(/\.0+$/, ""))) {
    const numeric = Number(readBack.replace(/[^\d.]/g, ""));
    if (!(numeric > 0) || Math.abs(numeric - Number(amountValue)) > 0.011) {
      step(trace, "amount", false, readBack || "değer yazılamadı");
      return reject(trace, "Tutar alanı yazılan değeri tutmadı");
    }
  }
  step(trace, "amount", true, readBack);

  const visiblePrice = parseVisiblePrice(await adapter.readText(selectors.priceSelector));
  if (!(order.expectedPrice > 0) || !(visiblePrice > 0)) {
    step(trace, "price", false, "Fiyat okunamadı");
    return reject(trace, "Görünen fiyat veya beklenen fiyat okunamadı");
  }
  const slip = slippagePercent(visiblePrice, order.expectedPrice);
  if (slip > Number(order.maxSlippagePercent)) {
    step(trace, "price", false, `Sapma %${slip.toFixed(2)}`);
    return reject(trace, `Fiyat sapması limiti aşıldı · %${slip.toFixed(2)} > %${order.maxSlippagePercent}`);
  }
  step(trace, "price", true, `$${visiblePrice} · sapma %${slip.toFixed(2)}`);

  if (!selectors.submitButtonSelector || !(await adapter.exists(selectors.submitButtonSelector))) {
    step(trace, "submit", false, "Gönder düğmesi yok");
    return reject(trace, "Emri Gönder düğmesi bulunamadı");
  }
  if (!(await adapter.isEnabled(selectors.submitButtonSelector))) {
    step(trace, "submit", false, "Gönder düğmesi kapalı");
    return reject(trace, "Emri Gönder düğmesi etkin değil");
  }
  step(trace, "submit", true, "Gönder düğmesi hazır");

  if (order.mode === "browser_dry_run") {
    step(trace, "dry-run", true, "Gönder ve Onayla tıklanmadı");
    return {
      status: "dry_run_ok",
      reason: "Dry-Run tamam · gönder tuşuna basılmadı",
      neden: "Dry-Run tamam · gönder tuşuna basılmadı",
      trace,
      clickedSubmit: false,
      clickedConfirm: false
    };
  }

  if (order.mode !== "browser_live") {
    return reject(trace, "Tarayıcı emir kipi geçersiz");
  }

  await adapter.click(selectors.submitButtonSelector);
  step(trace, "live-submit", true, "Emri Gönder tıklandı");
  let clickedConfirm = false;
  if (selectors.confirmButtonSelector && await adapter.exists(selectors.confirmButtonSelector) && await adapter.isEnabled(selectors.confirmButtonSelector)) {
    await adapter.click(selectors.confirmButtonSelector);
    clickedConfirm = true;
    step(trace, "confirm", true, "Onayla tıklandı");
  }
  if (typeof adapter.waitForStatus === "function") await adapter.waitForStatus();
  const statusText = typeof adapter.readStatus === "function" ? String(await adapter.readStatus() || "") : "";
  const filled = /gercek|filled|tamam|basar/i.test(statusText);
  return {
    status: filled ? "filled" : "submitted",
    reason: filled ? "Tarayıcı emri gerçekleşti olarak okundu" : "Tarayıcı emri gönderildi",
    neden: filled ? "Tarayıcı emri gerçekleşti olarak okundu" : "Tarayıcı emri gönderildi",
    trace,
    clickedSubmit: true,
    clickedConfirm
  };
}
