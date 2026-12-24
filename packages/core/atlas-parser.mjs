const HOST = "atlas.getmidas.com";

const HEADER_ALIASES = {
  symbol: ["varlik", "sembol", "asset", "symbol"],
  quantity: ["adet", "miktar", "quantity", "shares"],
  price: ["fiyat", "price"],
  averageCost: ["ort maliyet", "ortalama maliyet", "avg cost", "average cost"],
  positionValue: ["pozisyon", "position", "market value"],
  allocation: ["dagilim", "allocation", "weight"],
  dailyReturn: ["gunluk getiri", "daily return", "day return"],
  totalReturn: ["toplam getiri", "total return", "return"]
};

function normalizeHeader(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("tr-TR").replace(/ı/g, "i").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

export function currencyFromText(value) {
  const text = String(value || "").toUpperCase();
  const hasUsd = text.includes("$") || /\bUSD\b/.test(text);
  const hasTry = text.includes("₺") || /\b(?:TRY|TL)\b/.test(text);
  if (hasUsd === hasTry) return null;
  return hasUsd ? "USD" : "TRY";
}

export function parseLocaleNumber(value) {
  if (typeof value !== "string" || value.length > 128) return null;
  const text = value.trim().replace(/[−–]/g, "-");
  const match = /\d[\d.,]*/.exec(text);
  if (!match) return null;
  const negative = text.slice(0, match.index).includes("-");
  const digits = match[0];
  let normalized;
  const lastComma = digits.lastIndexOf(",");
  const lastDot = digits.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    const decimalMark = lastComma > lastDot ? "," : ".";
    const groupMark = decimalMark === "," ? "." : ",";
    normalized = digits.split(groupMark).join("").replace(decimalMark, ".");
  } else if (lastComma >= 0) {
    normalized = digits.replace(/,/g, ".");
  } else {
    const dotCount = (digits.match(/\./g) || []).length;
    normalized = dotCount > 1 ? digits.replace(/\./g, "") : digits;
  }
  if (!/^\d+(\.\d+)?$/.test(normalized)) return null;
  const parsed = Number(normalized) * (negative ? -1 : 1);
  return Number.isFinite(parsed) ? parsed : null;
}

function signedPercentFromText(value) {
  const text = String(value || "").replace(/[−–]/g, "-");
  const match = /([+-])?\s*%\s*(\d[\d.,]*)|([+-])?\s*(\d[\d.,]*)\s*%/.exec(text);
  if (!match) return null;
  const sign = match[1] || match[3] || "";
  const raw = match[2] || match[4];
  const parsed = parseLocaleNumber(raw);
  if (parsed === null) return null;
  return sign === "-" ? -Math.abs(parsed) : parsed;
}

export function parseAtlasReturnCell(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 128) {
    return { amount: null, percent: null, unit: null };
  }
  const text = value.trim();
  const currency = currencyFromText(text);
  const percent = signedPercentFromText(text);
  const amountSource = text.replace(/\([^)]*%[^)]*\)/g, " ").replace(/[+-]?\s*%\s*\d[\d.,]*|[+-]?\s*\d[\d.,]*\s*%/g, " ");
  const amount = currency || /[$₺]/.test(text) ? parseLocaleNumber(amountSource) ?? parseLocaleNumber(text) : (percent === null ? parseLocaleNumber(text) : null);
  if (currency || /[$₺]/.test(text)) {
    return { amount, percent, unit: currency === "TRY" ? "try" : "usd" };
  }
  if (percent !== null) return { amount: null, percent, unit: "percent" };
  if (amount !== null) return { amount, percent: null, unit: "usd" };
  return { amount: null, percent: null, unit: null };
}

function indexFor(headers, field) {
  const aliases = HEADER_ALIASES[field];
  return headers.findIndex(header => {
    const normalized = normalizeHeader(header);
    return aliases.some(alias => normalized === alias || normalized.startsWith(`${alias} `));
  });
}

export function parseAtlasVisibleTable(payload) {
  if (!payload || payload.schema !== "atlas.visible-table.v1") throw new Error("Unsupported snapshot schema");
  if (payload.pageOrigin !== `https://${HOST}`) throw new Error("Untrusted Atlas origin");
  const capturedAt = Date.parse(payload.capturedAt);
  if (!Number.isFinite(capturedAt)) throw new Error("Invalid capture timestamp");
  if (!Array.isArray(payload.headers) || payload.headers.length > 24) throw new Error("Invalid header list");
  if (!Array.isArray(payload.rows) || payload.rows.length > 300) throw new Error("Invalid row list");
  if (payload.headers.some(cell => typeof cell !== "string" || cell.length > 128)) throw new Error("Invalid header value");

  const indices = Object.fromEntries(Object.keys(HEADER_ALIASES).map(field => [field, indexFor(payload.headers, field)]));
  for (const required of ["symbol", "quantity", "price", "positionValue"]) {
    if (indices[required] < 0) throw new Error(`Missing required visible-table column: ${required}`);
  }

  const positions = [];
  const seenSymbols = new Set();
  for (const row of payload.rows) {
    if (!Array.isArray(row) || row.length > 24 || row.some(cell => typeof cell !== "string" || cell.length > 128)) throw new Error("Invalid row data");
    const symbol = (row[indices.symbol] || "").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol) || seenSymbols.has(symbol)) continue;
    const quantity = parseLocaleNumber(row[indices.quantity] || "");
    const price = parseLocaleNumber(row[indices.price] || "");
    const positionValue = parseLocaleNumber(row[indices.positionValue] || "");
    if (quantity === null || price === null || positionValue === null) continue;
    seenSymbols.add(symbol);
    const visibleCurrencies = new Set([currencyFromText(row[indices.price]), currencyFromText(row[indices.positionValue])].filter(Boolean));
    const dailyCell = indices.dailyReturn >= 0 ? parseAtlasReturnCell(row[indices.dailyReturn] || "") : { amount: null, percent: null, unit: null };
    const totalCell = indices.totalReturn >= 0 ? parseAtlasReturnCell(row[indices.totalReturn] || "") : { amount: null, percent: null, unit: null };
    const dailyPnl = dailyCell.unit === "percent" ? null : dailyCell.amount;
    const computedDailyPct = Number.isFinite(dailyPnl) && Number.isFinite(positionValue) && positionValue - dailyPnl > 0
      ? Math.round((dailyPnl / (positionValue - dailyPnl)) * 10000) / 100
      : null;
    positions.push({
      symbol,
      quantity,
      price,
      currency: visibleCurrencies.size === 1 ? [...visibleCurrencies][0] : null,
      averageCost: indices.averageCost >= 0 ? parseLocaleNumber(row[indices.averageCost] || "") : null,
      positionValue,
      allocationPercent: indices.allocation >= 0 ? parseLocaleNumber(row[indices.allocation] || "") : null,
      dailyReturn: dailyPnl ?? (dailyCell.unit === "percent" ? dailyCell.percent : parseLocaleNumber(row[indices.dailyReturn] || "")),
      dailyPnl,
      dailyReturnPct: dailyCell.percent ?? computedDailyPct,
      dailyReturnUnit: dailyCell.unit,
      totalReturn: totalCell.unit === "percent" ? totalCell.percent : (totalCell.amount ?? parseLocaleNumber(row[indices.totalReturn] || "")),
      totalPnl: totalCell.unit === "percent" ? null : totalCell.amount,
      totalReturnPct: totalCell.percent
    });
  }
  if (!positions.length) throw new Error("No valid positions found in visible table");
  const listedPositionValueByCurrency = {};
  for (const position of positions) {
    if (!position.currency) continue;
    listedPositionValueByCurrency[position.currency] = (listedPositionValueByCurrency[position.currency] || 0) + position.positionValue;
  }
  const detectedCurrencies = new Set(positions.map(position => position.currency));
  const portfolioCurrency = detectedCurrencies.size === 1 ? [...detectedCurrencies][0] : null;
  return {
    schema: "atlas.portfolio-snapshot.v1",
    source: "midas-atlas-visible-table",
    pageOrigin: `https://${HOST}`,
    capturedAt: new Date(capturedAt).toISOString(),
    receivedAt: new Date().toISOString(),
    positions,
    listedPositionValue: portfolioCurrency ? listedPositionValueByCurrency[portfolioCurrency] : null,
    listedPositionCurrency: portfolioCurrency,
    listedPositionValueByCurrency,
    note: "Visible positions only. Value may be delayed or incomplete and is not an account balance."
  };
}
