(() => {
  if (location.origin !== "https://atlas.getmidas.com") return;
  if (globalThis.__atlasTradingBridgeInstalled) return;
  globalThis.__atlasTradingBridgeInstalled = true;

  let observer;
  let timer;
  let captureInterval;
  let active = false;
  const lastPayloadByType = new Map();
  const lastCapturedAtByType = new Map();

  function isInvalidatedError(err) {
    return /Extension context invalidated/i.test(String(err?.message || err || ""));
  }

  function teardownInvalidated() {
    active = false;
    if (observer) {
      try { observer.disconnect(); } catch { /* already gone */ }
      observer = undefined;
    }
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (captureInterval) {
      clearInterval(captureInterval);
      captureInterval = undefined;
    }
    globalThis.__atlasTradingBridgeInstalled = false;
  }

  function sendRuntimeMessage(message) {
    try {
      const pending = chrome.runtime.sendMessage(message);
      if (pending && typeof pending.catch === "function") {
        pending.catch(err => {
          if (isInvalidatedError(err)) teardownInvalidated();
        });
      }
    } catch (err) {
      if (isInvalidatedError(err) || err) teardownInvalidated();
    }
  }

  const normalize = text => (text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("tr-TR").replace(/ı/g, "i").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const cellText = cell => (cell.innerText || cell.textContent || "").replace(/\s+/g, " ").trim().slice(0, 128);
  const isVisible = element => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const laidOut = rect.width > 0 && rect.height > 0;
    // Background Atlas tabs can report empty layout boxes while the DOM is still
    // populated. Keep reading the last rendered visible nodes instead of dropping capture.
    const backgroundLaidOut = document.hidden && (element.offsetWidth > 0 || element.offsetHeight > 0 || Boolean(cellText(element)));
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0 && (laidOut || backgroundLaidOut);
  };

  function extractSemanticTable() {
    const candidates = [...document.querySelectorAll("table, [role='grid'], [role='table']")].filter(isVisible);
    for (const table of candidates) {
      const rowNodes = [...table.querySelectorAll("tr, [role='row']")].filter(isVisible);
      if (!rowNodes.length) continue;
      const structuredRows = rowNodes.map(row => {
        const cells = [...row.querySelectorAll("th, td, [role='columnheader'], [role='gridcell'], [role='cell']")].filter(isVisible);
        return cells.map(cellText).filter((_, index) => index < 24);
      }).filter(row => row.length > 0);
      if (structuredRows.length < 2) continue;
      const headerIndex = structuredRows.findIndex(row => {
        const joined = normalize(row.join(" "));
        return joined.includes("varlik") && joined.includes("adet") && joined.includes("fiyat") && joined.includes("pozisyon");
      });
      if (headerIndex < 0) continue;
      const headers = structuredRows[headerIndex];
      const rows = structuredRows.slice(headerIndex + 1).filter(row => /^[A-Z][A-Z0-9.-]{0,11}$/.test((row[0] || "").toUpperCase()));
      return { headers, rows };
    }
    return null;
  }

  function exactTextNodeMap(root, labels) {
    const wanted = new Map(labels.map(label => [normalize(label), label]));
    const result = Object.fromEntries(labels.map(label => [label, []]));
    for (const element of root.querySelectorAll("th, td, span, div, [role='columnheader']")) {
      if (element.children.length > 1 || !isVisible(element)) continue;
      const label = wanted.get(normalize(cellText(element)));
      if (label) result[label].push(element);
    }
    for (const label of labels) {
      result[label].sort((a, b) => {
        const left = a.getBoundingClientRect();
        const right = b.getBoundingClientRect();
        return left.width * left.height - right.width * right.height;
      });
    }
    return result;
  }

  function fieldForHeader(label) {
    const value = normalize(label);
    if (["adet", "miktar", "quantity", "shares"].includes(value)) return "quantity";
    if (["fiyat", "price"].includes(value)) return "price";
    if (value.includes("ort maliyet") || value.includes("ortalama maliyet") || value.includes("avg cost")) return "averageCost";
    if (value === "pozisyon" || value === "position" || value === "market value") return "positionValue";
    if (value.includes("dagilim") || value.includes("allocation") || value.includes("weight")) return "allocation";
    if (value.includes("gunluk getiri") || value.includes("daily return")) return "dailyReturn";
    if (value.includes("toplam getiri") || value.includes("total return")) return "totalReturn";
    return null;
  }

  function headerCellBounds(labelNode) {
    let element = labelNode;
    while (element && element !== document.body) {
      const rect = element.getBoundingClientRect();
      if (rect.height >= 28 && rect.height <= 48) return rect;
      element = element.parentElement;
    }
    return null;
  }

  function extractRenderedAtlasGrid() {
    const labels = ["Varlık", "Adet", "Fiyat", "Ort. Maliyet", "Pozisyon", "Dağılım", "Günlük getiri", "Toplam getiri"];
    const symbolCandidates = exactTextNodeMap(document, ["Varlık"])["Varlık"];
    for (const symbolNode of symbolCandidates) {
      let root = symbolNode.parentElement;
      while (root && root !== document.body) {
        const rect = root.getBoundingClientRect();
        if (rect.width >= 350 && rect.height >= 150) {
          const labelIndex = exactTextNodeMap(root, labels);
          const labelNodes = Object.fromEntries(labels.map(label => [label, labelIndex[label][0] || null]));
          if (labels.every(label => labelNodes[label])) {
            const body = [...root.children].find(child => child.getBoundingClientRect().height > rect.height * 0.5);
            if (!body) break;
            const headerInfo = labels.slice(1).map(label => {
              const bounds = headerCellBounds(labelNodes[label]);
              return bounds ? { label: cellText(labelNodes[label]), field: fieldForHeader(label), left: bounds.left, right: bounds.right } : null;
            }).filter(item => item && item.field).sort((a, b) => a.left - b.left);
            if (!headerInfo.some(item => item.field === "quantity") || !headerInfo.some(item => item.field === "price") || !headerInfo.some(item => item.field === "positionValue")) break;

            // Atlas currently wraps the split fixed-symbol and scrolling-value columns
            // in one flex container below the body viewport.
            const bodyContainer = body.children.length === 1 && body.firstElementChild.children.length >= 2
              ? body.firstElementChild
              : body;
            const bodyChildren = [...bodyContainer.children];
            const symbolColumn = bodyChildren.find(child => child.getBoundingClientRect().width >= 140 && child.getBoundingClientRect().width <= 240);
            if (!symbolColumn) break;
            const symbolRows = [];
            const symbolLeaves = [...symbolColumn.querySelectorAll("span, div")].filter(element => {
              if (element.children.length !== 0 || !isVisible(element)) return false;
              return /^[A-Z][A-Z0-9.-]{0,11}(?:\s|$)/.test(cellText(element).toUpperCase());
            });
            for (const leaf of symbolLeaves) {
              const symbol = cellText(leaf).toUpperCase().match(/^([A-Z][A-Z0-9.-]{0,11})(?:\s|$)/)?.[1];
              if (!symbol) continue;
              let row = leaf.parentElement;
              while (row && row !== symbolColumn) {
                const rowRect = row.getBoundingClientRect();
                if (rowRect.height >= 28 && rowRect.height <= 45 && rowRect.width >= 140 && rowRect.width <= 240) {
                  symbolRows.push({ symbol, top: rowRect.top });
                  break;
                }
                row = row.parentElement;
              }
            }

            const numericRows = [...bodyContainer.querySelectorAll("div")].filter(row => {
              const rect = row.getBoundingClientRect();
              return rect.height >= 28 && rect.height <= 45 && row.children.length >= headerInfo.length && row.children.length <= headerInfo.length + 2;
            });
            const rows = [];
            for (const numericRow of numericRows) {
              const rowRect = numericRow.getBoundingClientRect();
              const symbol = symbolRows.find(item => Math.abs(item.top - rowRect.top) <= 2)?.symbol;
              if (!symbol) continue;
              const cells = [...numericRow.children];
              const valuesByField = {};
              for (const header of headerInfo) {
                const cell = cells
                  .map(element => ({ element, rect: element.getBoundingClientRect() }))
                  .filter(item => item.rect.width > 0 && item.rect.height > 0)
                  .sort((a, b) => Math.abs((a.rect.left + a.rect.right) / 2 - (header.left + header.right) / 2) - Math.abs((b.rect.left + b.rect.right) / 2 - (header.left + header.right) / 2))[0];
                if (cell) valuesByField[header.field] = cellText(cell.element);
              }
              if ([valuesByField.quantity, valuesByField.price, valuesByField.positionValue].some(value => !value)) continue;
              rows.push({ symbol, valuesByField, top: rowRect.top });
            }
            const uniqueRows = [...new Map(rows.map(row => [`${row.symbol}:${Math.round(row.top)}`, row])).values()];
            if (!uniqueRows.length) return null;
            const orderedFields = [...new Set(headerInfo.map(item => item.field))];
            return {
              headers: ["Varlık", ...orderedFields.map(field => headerInfo.find(item => item.field === field).label)],
              rows: uniqueRows.map(row => [row.symbol, ...orderedFields.map(field => row.valuesByField[field] || "")])
            };
          }
        }
        root = root.parentElement;
      }
    }
    return null;
  }

  function extractVisibleTable() {
    return extractSemanticTable() || extractRenderedAtlasGrid();
  }

  function isWatchlistModule(element) {
    let current = element.parentElement;
    // Atlas nests widget rows several layers below the module toolbar. Allow
    // enough ancestors for the module title to remain in scope after layout changes.
    for (let depth = 0; current && current !== document.body && depth < 24; depth += 1, current = current.parentElement) {
      const labels = [...current.querySelectorAll("h1, h2, h3, h4, [role='heading'], button, [role='combobox'], div, span")]
        .filter(isVisible)
        .map(node => node.getAttribute("aria-label") || cellText(node))
        .map(normalize);
      if (labels.some(value => ["takip listesi", "takip listesi sec", "takip ettiklerim", "watchlist"].includes(value))) return true;
      const assetCount = labels.some(value => /^(?:varlik|asset) \d+$/.test(value));
      const hasPrice = labels.some(value => ["fiyat", "price"].includes(value));
      const periods = ["gunluk", "haftalik", "aylik"].every(period => labels.some(value => value === period || value === `% ${period}`));
      const portfolioField = labels.some(value => /^(?:adet|miktar|quantity|shares|pozisyon|position|ort maliyet|ortalama maliyet|average cost)(?: |$)/.test(value));
      if (assetCount && hasPrice && periods && !portfolioField) return true;
    }
    return false;
  }

  function quoteHeaderField(label) {
    const value = normalize(label);
    const matches = aliases => aliases.some(alias => value === alias || value.startsWith(`${alias} `));
    if (matches(["varlik", "sembol", "asset", "symbol", "ticker"])) return "symbol";
    if (matches(["fiyat", "price", "son", "son fiyat", "last", "last price", "current price", "market price"])) return "price";
    if (matches(["piyasa", "market", "borsa", "exchange"])) return "market";
    if (matches(["para birimi", "currency"])) return "currency";
    if (matches(["degisim", "gunluk degisim", "daily change", "day change", "change", "degisim yuzdesi", "daily change percent"])) return "change";
    return null;
  }

  function extractSemanticVisibleQuoteTable() {
    const candidates = [...document.querySelectorAll("table, [role='grid'], [role='table']")]
      .filter(element => isVisible(element) && isWatchlistModule(element));
    for (const table of candidates) {
      const rows = [...table.querySelectorAll("tr, [role='row']")]
        .filter(isVisible)
        .map(row => [...row.querySelectorAll("th, td, [role='columnheader'], [role='gridcell'], [role='cell']")]
          .filter(isVisible)
          .slice(0, 24)
          .map(cellText))
        .filter(row => row.length > 0);
      const headerIndex = rows.findIndex(row => {
        const fields = row.map(quoteHeaderField);
        const normalized = row.map(normalize);
        const hasPortfolioColumns = normalized.some(value => /^(adet|miktar|quantity|shares|pozisyon|position|market value|ort maliyet|average cost)( |$)/.test(value));
        return !hasPortfolioColumns && fields.includes("symbol") && fields.includes("price");
      });
      if (headerIndex < 0) continue;
      const headers = rows[headerIndex];
      const symbolIndex = headers.findIndex(header => quoteHeaderField(header) === "symbol");
      const priceIndex = headers.findIndex(header => quoteHeaderField(header) === "price");
      const dataRows = rows.slice(headerIndex + 1).filter(row => {
        const symbol = (row[symbolIndex] || "").trim().toUpperCase();
        return symbolIndex >= 0 && priceIndex >= 0 && /^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol) && Boolean(row[priceIndex]);
      });
      if (!dataRows.length) continue;
      return { headers, rows: dataRows };
    }
    return null;
  }

  function extractAccessibleWatchlistRows() {
    const leafNodes = [...document.querySelectorAll("*")].filter(element => element.children.length === 0);
    const priceNodes = leafNodes.filter(element => {
      if (!isVisible(element) || !isWatchlistModule(element)) return false;
      const label = normalize(element.getAttribute("aria-label"));
      const rendered = cellText(element);
      return /^(son fiyat|last price|price)\s+/.test(label) || /^(?:[$€£]\s*|USD\s*|TRY\s*|₺\s*)\d/.test(rendered);
    });
    // Atlas may render symbols as a different leaf element than span/div.
    const symbolNodes = leafNodes.filter(element => {
      if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(cellText(element).toUpperCase())) return false;
      return isVisible(element) && isWatchlistModule(element);
    });
    const rows = [];
    const seenSymbols = new Set();

    function periodHeaders(element) {
      const map = label => {
        const value = normalize(label);
        if (/^(1d|1g|gunluk|daily)(\s|$)/.test(value)) return "1D";
        if (/^(1w|1h|haftalik|weekly)(\s|$)/.test(value)) return "1W";
        if (/^(1m|1a|aylik|monthly)(\s|$)/.test(value)) return "1M";
        if (/^(3m|3a|3 aylik)(\s|$)/.test(value)) return "3M";
        if (/^(1y|yillik|yearly)(\s|$)/.test(value)) return "1Y";
        return null;
      };
      let current = element.parentElement;
      for (let depth = 0; current && current !== document.body && depth < 24; depth += 1, current = current.parentElement) {
        const periods = [...current.querySelectorAll("button, [role='columnheader']")].filter(isVisible).map(node => ({ label: cellText(node), period: map(cellText(node)) })).filter(item => item.period);
        if (periods.length) return periods;
      }
      return [];
    }

    function visibleRow(element, minWidth, maxWidth) {
      let current = element;
      while (current && current !== document.body) {
        const rect = current.getBoundingClientRect();
        if (rect.height >= 28 && rect.height <= 45 && rect.width >= minWidth && rect.width <= maxWidth) return current;
        current = current.parentElement;
      }
      return null;
    }

    const symbolRows = symbolNodes.map(element => ({
      symbol: cellText(element).toUpperCase(),
      row: visibleRow(element, 60, 240)
    })).filter(item => item.row);

    for (const priceNode of priceNodes) {
      const label = priceNode.getAttribute("aria-label") || "";
      const priceText = label.replace(/^(?:son fiyat|last price|price)\s+/i, "").trim() || cellText(priceNode);
      if (!priceText || !/\d/.test(priceText)) continue;

      const row = visibleRow(priceNode, 180, Number.POSITIVE_INFINITY);
      if (!row || !isWatchlistModule(row)) continue;
      const rect = row.getBoundingClientRect();
      if (rows.some(item => item.row === row)) continue;

      const alignedSymbols = symbolRows.filter(item => {
        const symbolRect = item.row.getBoundingClientRect();
        return Math.abs(symbolRect.top - rect.top) <= 2 && symbolRect.left < rect.left;
      });
      if (alignedSymbols.length !== 1) continue;
      const symbol = alignedSymbols[0].symbol;
      if (seenSymbols.has(symbol)) continue;
      seenSymbols.add(symbol);
      const periodLabels = periodHeaders(row);
      const percentValues = [...row.querySelectorAll("*")].filter(element => element.children.length === 0 && isVisible(element)).map(cellText).filter(value => /^[+−-]?\s*\d+(?:[.,]\d+)?\s*%$/.test(value));
      const returns = Object.fromEntries(periodLabels.map((item, index) => [item.period, percentValues[index] || ""]));
      rows.push({ symbol, priceText, returns, row });
    }

    if (!rows.length) return null;
    const availablePeriods = [...new Set(rows.flatMap(row => Object.keys(row.returns)))];
    const labels = { "1D": "Günlük %", "1W": "Haftalık %", "1M": "Aylık %", "3M": "3 aylık %", "1Y": "Yıllık %" };
    return { headers: ["Sembol", "Son fiyat", ...availablePeriods.map(period => labels[period])], rows: rows.map(row => [row.symbol, row.priceText, ...availablePeriods.map(period => row.returns[period] || "")]) };
  }

  function extractSplitWatchlist() {
    const columns = [
      ["daily", "Günlük %"], ["weekly", "Haftalık %"], ["monthly", "Aylık %"]
    ];
    for (const picker of document.querySelectorAll('[aria-label="Takip listesi seç"]')) {
      if (!isVisible(picker)) continue;
      let root = picker.parentElement;
      while (root && root !== document.body && !root.querySelector('[data-slot="split-table-row"] [data-column-id="last"]')) {
        root = root.parentElement;
      }
      if (!root || root === document.body) continue;
      const symbols = [...root.querySelectorAll('[data-slot="split-table-row"] [data-column-id="symbol"]')].filter(isVisible);
      const rows = [];
      for (const row of root.querySelectorAll('[data-slot="split-table-row"]')) {
        const price = row.querySelector('[data-column-id="last"]');
        if (!price || !isVisible(price)) continue;
        const aligned = symbols.filter(symbol => Math.abs(symbol.parentElement.getBoundingClientRect().top - row.getBoundingClientRect().top) <= 2);
        if (aligned.length !== 1) continue;
        const symbol = cellText(aligned[0]);
        if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol)) continue;
        const returns = columns.map(([id]) => {
          const cell = row.querySelector(`[data-column-id="${id}"]`);
          if (!cell || !isVisible(cell)) return "";
          const match = cellText(cell).match(/^([+−-]?)\s*%?\s*(\d+(?:[.,]\d+)?)\s*%?/);
          return match && cellText(cell).includes("%")
            ? `${match[1].replace("−", "-")}${match[2]}%` : "";
        });
        rows.push([symbol, cellText(price), ...returns]);
      }
      if (rows.length) return { headers: ["Sembol", "Son fiyat", ...columns.map(([, label]) => label)], rows };
    }
    return null;
  }

  function extractVisibleQuoteTable() {
    return extractSplitWatchlist() || extractSemanticVisibleQuoteTable() || extractAccessibleWatchlistRows();
  }

  function sendTable(table, schema, { force = false } = {}) {
    const now = Date.now();
    const fingerprint = JSON.stringify(table);
    const lastPayload = lastPayloadByType.get(schema) || "";
    const lastCapturedAt = lastCapturedAtByType.get(schema) || 0;
    if (!force && fingerprint === lastPayload && now - lastCapturedAt < 15000) return;
    lastPayloadByType.set(schema, fingerprint);
    lastCapturedAtByType.set(schema, now);
    const payload = {
      schema,
      pageOrigin: location.origin,
      capturedAt: new Date(now).toISOString(),
      headers: table.headers,
      rows: table.rows
    };
    sendRuntimeMessage({ type: "atlas:visible-snapshot", payload });
  }

  let lastChartCapture=0;
  function sendVisibleCharts({ force = false } = {}) {
    const now=Date.now();
    if(!force && now-lastChartCapture<9000)return false;
    let sent=false;
    for(const chart of document.querySelectorAll(".chart-v2")){
      if(!isVisible(chart)||chart.querySelector("canvas:hover"))continue;
      const priceNode=chart.querySelector("[data-chart-instrument-price]"),
        interval=chart.querySelector('[data-gtm-handle="chart-interval-select"]')?.getAttribute("data-gtm-interval"),
        symbol=priceNode?.parentElement?.firstElementChild?.textContent?.trim();
      if(interval!=="5m"||!/^[A-Z][A-Z0-9.-]{0,11}$/.test(symbol||"")||!priceNode)continue;
      const price=[...priceNode.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent).join("").trim();
      if(!price.includes("$"))continue;
      const fields={};
      for(const [key,label] of Object.entries({open:"A",high:"Y",low:"D",close:"K",volume:"H"})){
        const item=chart.querySelector('[data-chart-legend-item="'+label+'"]');
        if(item&&isVisible(item))fields[key]=item.querySelector("[data-chart-legend-value]")?.textContent?.trim()?.split(/\s+\(/)[0];
      }
      if(Object.values(fields).length!==5||Object.values(fields).some(v=>!v))continue;
      const payload={schema:"atlas.visible-chart.v1",pageOrigin:location.origin,capturedAt:new Date(now).toISOString(),
        symbol,interval,currency:"USD",price,...fields};
      sendRuntimeMessage({type:"atlas:visible-snapshot",payload});
      sent=true;
    }
    if(sent)lastChartCapture=now;
    return sent;
  }

  function sendSnapshot({ force = false } = {}) {
    if (!active) return;
    const chartSent = sendVisibleCharts({ force });
    const positions = extractVisibleTable();
    const quotes = extractVisibleQuoteTable();
    if (!positions && !quotes && !chartSent) {
      sendRuntimeMessage({ type: "atlas:bridge-status", status: "no-table" });
      return;
    }
    if (positions?.rows?.length) sendTable(positions, "atlas.visible-table.v1", { force });
    if (quotes?.rows?.length) sendTable(quotes, "atlas.visible-quotes.v1", { force });
  }

  function scheduleCapture() {
    if (!active || timer) return;
    timer = setTimeout(() => { timer = null; sendSnapshot(); }, 900);
  }

  try {
  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "atlas:begin-capture") {
      active = true;
      lastPayloadByType.clear();
      lastCapturedAtByType.clear();
      if (observer) observer.disconnect();
      if (captureInterval) clearInterval(captureInterval);
      observer = new MutationObserver(scheduleCapture);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      captureInterval = setInterval(sendSnapshot, 10000);
      sendSnapshot();
    }
    if (message?.type === "atlas:request-snapshot") {
      if (!active) {
        active = true;
        if (observer) observer.disconnect();
        if (captureInterval) clearInterval(captureInterval);
        observer = new MutationObserver(scheduleCapture);
        observer.observe(document.body, { childList: true, subtree: true, characterData: true });
        captureInterval = setInterval(sendSnapshot, 10000);
      }
      sendSnapshot({ force: true });
    }
    if (message?.type === "atlas:end-capture") {
      active = false;
      if (observer) observer.disconnect();
      observer = undefined;
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (captureInterval) clearInterval(captureInterval);
      captureInterval = undefined;
      sendRuntimeMessage({ type: "atlas:bridge-status", status: "stopped" });
    }
  });
  } catch (err) {
    teardownInvalidated();
  }
})();
