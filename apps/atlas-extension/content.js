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

  const normalize = text => (text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("tr-TR").replace(/ı/g, "i").replace(/[^\p{L}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
  const isVisible = element => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
  };
  const cellText = cell => (cell.innerText || cell.textContent || "").replace(/\s+/g, " ").trim().slice(0, 128);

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
    for (let depth = 0; current && current !== document.body && depth < 10; depth += 1, current = current.parentElement) {
      const headings = [...current.querySelectorAll("h1, h2, h3, h4, [role='heading'], button, [role='combobox']")]
        .filter(isVisible)
        .map(node => node.getAttribute("aria-label") || cellText(node))
        .map(normalize);
      if (headings.some(value => value === "takip listesi" || value === "takip listesi sec" || value === "watchlist")) return true;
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
    const priceNodes = [...document.querySelectorAll("[aria-label]")].filter(element => {
      if (!isVisible(element) || !isWatchlistModule(element)) return false;
      const label = normalize(element.getAttribute("aria-label"));
      return /^(son fiyat|last price|price)\s+/.test(label);
    });
    const rows = [];
    const seenSymbols = new Set();

    for (const priceNode of priceNodes) {
      const label = priceNode.getAttribute("aria-label") || "";
      const priceText = label.replace(/^(?:son fiyat|last price|price)\s+/i, "").trim();
      if (!priceText || !/\d/.test(priceText)) continue;

      let row = priceNode.parentElement;
      while (row && row !== document.body) {
        const rect = row.getBoundingClientRect();
        const childCount = row.children.length;
        if (rect.height >= 28 && rect.height <= 45 && rect.width >= 180 && childCount >= 4 && childCount <= 8) break;
        row = row.parentElement;
      }
      if (!row || row === document.body || !isWatchlistModule(row)) continue;

      const rowPriceNodes = [...row.querySelectorAll("[aria-label]")].filter(element => {
        const value = normalize(element.getAttribute("aria-label"));
        return /^(son fiyat|last price|price)\s+/.test(value);
      });
      if (rowPriceNodes.length !== 1 || rowPriceNodes[0] !== priceNode) continue;

      const firstCell = row.children[0];
      const firstCellText = cellText(firstCell).toUpperCase();
      const symbol = firstCellText.match(/^([A-Z][A-Z0-9.-]{0,11})(?=\s|$)/)?.[1];
      if (!symbol || seenSymbols.has(symbol)) continue;
      seenSymbols.add(symbol);
      rows.push([symbol, priceText]);
    }

    return rows.length ? { headers: ["Sembol", "Son fiyat"], rows } : null;
  }

  function extractVisibleQuoteTable() {
    return extractSemanticVisibleQuoteTable() || extractAccessibleWatchlistRows();
  }

  function sendTable(table, schema) {
    const now = Date.now();
    const fingerprint = JSON.stringify(table);
    const lastPayload = lastPayloadByType.get(schema) || "";
    const lastCapturedAt = lastCapturedAtByType.get(schema) || 0;
    if (fingerprint === lastPayload && now - lastCapturedAt < 15000) return;
    lastPayloadByType.set(schema, fingerprint);
    lastCapturedAtByType.set(schema, now);
    const payload = {
      schema,
      pageOrigin: location.origin,
      capturedAt: new Date(now).toISOString(),
      headers: table.headers,
      rows: table.rows
    };
    chrome.runtime.sendMessage({ type: "atlas:visible-snapshot", payload }).catch(() => {});
  }

  function sendSnapshot() {
    if (!active) return;
    const positions = extractVisibleTable();
    const quotes = extractVisibleQuoteTable();
    if (!positions && !quotes) {
      chrome.runtime.sendMessage({ type: "atlas:bridge-status", status: "no-table" }).catch(() => {});
      return;
    }
    if (positions?.rows?.length) sendTable(positions, "atlas.visible-table.v1");
    if (quotes?.rows?.length) sendTable(quotes, "atlas.visible-quotes.v1");
  }

  function scheduleCapture() {
    if (!active || timer) return;
    timer = setTimeout(() => { timer = null; sendSnapshot(); }, 900);
  }

  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "atlas:begin-capture") {
      active = true;
      lastPayloadByType.clear();
      lastCapturedAtByType.clear();
      if (observer) observer.disconnect();
      if (captureInterval) clearInterval(captureInterval);
      observer = new MutationObserver(scheduleCapture);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      captureInterval = setInterval(scheduleCapture, 10000);
      sendSnapshot();
    }
    if (message?.type === "atlas:end-capture") {
      active = false;
      if (observer) observer.disconnect();
      observer = undefined;
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (captureInterval) clearInterval(captureInterval);
      captureInterval = undefined;
      chrome.runtime.sendMessage({ type: "atlas:bridge-status", status: "stopped" }).catch(() => {});
    }
  });
})();
