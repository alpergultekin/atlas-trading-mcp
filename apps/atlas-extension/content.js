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
  const CAPTURE_DEBOUNCE_MS = 3000;
  const CAPTURE_MIN_GAP_MS = 2500;
  let lastSnapshotAt = 0;
  const isVisible = element => {
    if (!element || element.hidden) return false;
    if (element.getAttribute?.("aria-hidden") === "true") return false;
    // Cheap layout checks first so price-tick snapshots do not force a full-page reflow.
    if (!document.hidden && element.offsetParent === null && element !== document.body && element !== document.documentElement) {
      const position = getComputedStyle(element).position;
      if (position !== "fixed" && position !== "sticky") return false;
    }
    const style = getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) return false;
    const rect = element.getBoundingClientRect();
    const laidOut = rect.width > 0 && rect.height > 0;
    // Background Atlas tabs can report empty layout boxes while the DOM is still
    // populated. Keep reading the last rendered visible nodes instead of dropping capture.
    const backgroundLaidOut = document.hidden && (element.offsetWidth > 0 || element.offsetHeight > 0 || Boolean(cellText(element)));
    return laidOut || backgroundLaidOut;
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

  function cssEscape(value) {
    return String(value || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  }

  function stableSelector(element) {
    const testId = element.getAttribute("data-testid") || element.getAttribute("data-test-id");
    if (testId) return `[data-testid="${cssEscape(testId)}"]`;
    const gtm = element.getAttribute("data-gtm-handle");
    if (gtm) return `[data-gtm-handle="${cssEscape(gtm)}"]`;
    if (element.id && /^[A-Za-z][\w:-]*$/.test(element.id)) return `#${element.id}`;
    const tag = element.tagName.toLowerCase();
    const aria = element.getAttribute("aria-label");
    if (aria) return `${tag}[aria-label="${cssEscape(aria)}"]`;
    const placeholder = element.getAttribute("placeholder");
    if (placeholder) return `${tag}[placeholder="${cssEscape(placeholder)}"]`;
    const text = cellText(element);
    if (text && text.length <= 32 && (tag === "button" || element.getAttribute("role") === "tab" || element.getAttribute("role") === "button")) {
      return `${tag}`;
    }
    const parent = element.parentElement;
    if (!parent) return tag;
    const siblings = [...parent.children].filter(child => child.tagName === element.tagName);
    const index = siblings.indexOf(element) + 1;
    return `${stableSelector(parent)} > ${tag}:nth-of-type(${Math.max(1, index)})`;
  }

  const PROBE_INTERACTIVE_SELECTOR = "button, input, textarea, select, [role='tab'], [role='button'], [role='textbox'], [role='spinbutton'], [data-testid], [data-gtm-handle], [role='status'], [role='alert']";
  const PROBE_PANEL_SELECTOR = "form, [role='dialog'], [aria-modal='true']";
  const PROBE_PANEL_HEADER_SELECTOR = "label, h1, h2, h3, [role='heading'], [data-testid], [data-gtm-handle], [data-chart-instrument-price], [aria-label]";
  const ORDER_SIDE_LABEL = /^(al|sat|alis|satis|piyasa|limit|buy|sell|market)$/;

  function queryAll(selector, root = document) {
    try { return [...(root.querySelectorAll?.(selector) || [])]; } catch { return []; }
  }

  function collectOpenShadowRoots(scope) {
    const roots = [];
    const hosts = queryAll("button, input, textarea, select, form, [role='dialog'], [aria-modal='true'], [data-testid], [data-gtm-handle]", scope);
    for (const host of hosts) {
      if (host.shadowRoot) roots.push(host.shadowRoot);
      for (const child of queryAll("*", host)) {
        if (child.shadowRoot) roots.push(child.shadowRoot);
      }
    }
    return roots;
  }

  function collectProbeScopes() {
    const scopes = [document];
    const seen = new Set();
    const visit = scope => {
      for (const shadow of collectOpenShadowRoots(scope)) {
        if (seen.has(shadow)) continue;
        seen.add(shadow);
        scopes.push(shadow);
        visit(shadow);
      }
    };
    visit(document);
    return scopes;
  }

  function queryAllScopes(selector, scopes) {
    const nodes = [];
    const seen = new Set();
    for (const scope of scopes) {
      for (const node of queryAll(selector, scope)) {
        if (seen.has(node)) continue;
        seen.add(node);
        nodes.push(node);
      }
    }
    return nodes;
  }

  function isOrderSideControl(element) {
    const label = normalize(element.getAttribute?.("aria-label") || cellText(element));
    return ORDER_SIDE_LABEL.test(label);
  }

  function findOrderPanelRoots(scopes) {
    const panels = queryAllScopes(PROBE_PANEL_SELECTOR, scopes).filter(isVisible);
    if (panels.length) return panels;
    const markers = queryAllScopes("button, [role='tab'], [role='button']", scopes).filter(element => isVisible(element) && isOrderSideControl(element));
    const roots = [];
    for (const marker of markers) {
      let current = marker.parentElement;
      for (let depth = 0; current && current !== document.body && depth < 10; depth += 1, current = current.parentElement) {
        if (queryAll("input, textarea, [role='textbox'], [role='spinbutton']", current).length) {
          roots.push(current);
          break;
        }
      }
    }
    return [...new Set(roots)];
  }

  function nearbyInputText(element) {
    const bits = [];
    const id = element.id;
    if (id) {
      const escaped = cssEscape(id);
      const label = document.querySelector?.(`label[for="${escaped}"]`);
      if (label) bits.push(cellText(label));
    }
    const wrapped = element.closest?.("label");
    if (wrapped) bits.push(cellText(wrapped));
    const labelledBy = element.getAttribute?.("aria-labelledby");
    if (labelledBy) {
      for (const labelId of labelledBy.split(/\s+/)) {
        const node = document.getElementById?.(labelId);
        if (node) bits.push(cellText(node));
      }
    }
    if (element.parentElement) bits.push(cellText(element.parentElement).slice(0, 80));
    return bits.filter(Boolean).join(" ").slice(0, 128);
  }

  function elementInOrderPanel(element, panels) {
    return panels.some(panel => panel === element || panel.contains?.(element));
  }

  function classifyProbeCandidate(candidate) {
    const blob = normalize([candidate.text, candidate.ariaLabel, candidate.placeholder, candidate.dataTestId, candidate.dataGtmHandle, candidate.nearbyText, candidate.name, candidate.id, candidate.inputMode, candidate.type].filter(Boolean).join(" "));
    const kinds = [];
    const chartTrigger = candidate.dataGtmHandle === "chart-buy" || candidate.dataGtmHandle === "chart-sell";
    if (/^[A-Z][A-Z0-9.-]{0,11}$/.test(String(candidate.text || "").trim().toUpperCase())) kinds.push("symbol");
    if (blob === "al" || blob === "alis" || blob === "buy" || (/\bal\b/.test(blob) && blob.length <= 24 && !/\bsat\b/.test(blob))) kinds.push("buy");
    if (blob === "sat" || blob === "satis" || blob === "sell" || (/\bsat\b/.test(blob) && blob.length <= 24)) kinds.push("sell");
    if (/\bpiyasa\b/.test(blob) || blob === "market") kinds.push("marketType");
    if (blob === "limit" || (/\blimit\b/.test(blob) && blob.length <= 24)) kinds.push("limitType");
    const amountHint = /\b(tutar|adet|miktar|lot|usd|amount|quantity|qty)\b/.test(blob) || blob === "$" || /\$/.test(candidate.placeholder || candidate.ariaLabel || candidate.nearbyText || "");
    const priceHint = /\b(fiyat|price)\b/.test(blob);
    const numericInput = (candidate.tag === "input" || candidate.role === "textbox" || candidate.role === "spinbutton")
      && (["", "text", "number", "tel"].includes(String(candidate.type || "text").toLowerCase()) || candidate.inputMode === "decimal" || candidate.inputMode === "numeric");
    if (amountHint) kinds.push("amount");
    if (numericInput && (amountHint || candidate.inOrderPanel || candidate.inputMode === "decimal" || candidate.inputMode === "numeric")) {
      if (priceHint && !amountHint && !candidate.inOrderPanel) {
        if (!kinds.includes("price")) kinds.push("price");
      } else if (!kinds.includes("amount")) {
        kinds.push("amount");
      }
    }
    if (/\$\s*\d/.test(candidate.text || "") || priceHint) kinds.push("price");
    if (/\b(emri gonder|emir gonder|gonder|submit|alis emri|satis emri|devam)\b/.test(blob)) kinds.push("submit");
    if (/\b(onayla|onay|confirm)\b/.test(blob)) kinds.push("confirm");
    if (candidate.role === "status" || candidate.role === "alert" || /\b(toast|durum|status)\b/.test(blob)) kinds.push("status");
    if (!chartTrigger && (blob === "al" || blob === "sat" || blob === "alis emri" || blob === "satis emri" || blob === "devam") && (candidate.tag === "button" || candidate.role === "button") && !kinds.includes("submit")) {
      kinds.push("submit");
    }
    return [...new Set(kinds)];
  }

  function probeOrderPanel() {
    const scopes = collectProbeScopes();
    const panels = findOrderPanelRoots(scopes);
    const nodes = [
      ...queryAllScopes(PROBE_INTERACTIVE_SELECTOR, scopes),
      ...panels.flatMap(panel => queryAll(PROBE_PANEL_HEADER_SELECTOR, panel))
    ];
    const candidates = [];
    const seen = new Set();
    for (const element of nodes) {
      if (!isVisible(element)) continue;
      const text = cellText(element);
      const tag = element.tagName.toLowerCase();
      const candidate = {
        tag,
        text,
        ariaLabel: element.getAttribute("aria-label"),
        placeholder: element.getAttribute("placeholder"),
        dataTestId: element.getAttribute("data-testid") || element.getAttribute("data-test-id"),
        dataGtmHandle: element.getAttribute("data-gtm-handle"),
        role: element.getAttribute("role"),
        type: element.getAttribute("type") || element.type || null,
        inputMode: element.getAttribute("inputmode") || element.inputMode || null,
        name: element.getAttribute("name") || element.name || null,
        id: element.id || null,
        nearbyText: tag === "input" || tag === "textarea" || element.getAttribute("role") === "textbox" ? nearbyInputText(element) : null,
        inOrderPanel: elementInOrderPanel(element, panels),
        selector: stableSelector(element)
      };
      const kinds = classifyProbeCandidate(candidate);
      if (!kinds.length) continue;
      const key = `${candidate.selector}|${candidate.text}|${kinds.join(",")}`;
      if (seen.has(key)) continue;
      seen.add(key);
      candidates.push({ ...candidate, kinds });
      if (candidates.length >= 80) break;
    }
    return {
      schema: "atlas.order-panel-probe.v1",
      pageOrigin: location.origin,
      capturedAt: new Date().toISOString(),
      candidates
    };
  }

  function querySelectorSafe(selector) {
    if (!selector) return null;
    try { return document.querySelector(selector); } catch { return null; }
  }

  function setNativeValue(element, value) {
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
    if (descriptor?.set) descriptor.set.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function parsePrice(value) {
    const match = String(value || "").replace(",", ".").match(/(\d+(?:\.\d+)?)/);
    const price = match ? Number(match[1]) : NaN;
    return Number.isFinite(price) && price > 0 ? price : null;
  }

  async function executeBrowserOrder(order, schema) {
    const trace = [];
    const reject = reason => ({ status: "rejected", reason, neden: reason, trace, clickedSubmit: false });
    const selectors = schema?.selectors || {};
    if (location.origin !== "https://atlas.getmidas.com") {
      trace.push({ step: "origin", ok: false, detail: location.origin });
      return reject("Sayfa kökeni https://atlas.getmidas.com değil · emir durduruldu");
    }
    trace.push({ step: "origin", ok: true, detail: "Atlas kökeni doğrulandı" });
    const symbolNode = querySelectorSafe(selectors.symbolSelector);
    const visibleSymbol = cellText(symbolNode || document.body).toUpperCase();
    if (!visibleSymbol.includes(String(order.symbol || "").toUpperCase())) {
      trace.push({ step: "symbol", ok: false, detail: visibleSymbol.slice(0, 40) });
      return reject("Görünen sembol emir sembolü ile eşleşmiyor");
    }
    trace.push({ step: "symbol", ok: true, detail: order.symbol });
    const sideSelector = order.side === "sell" ? selectors.sellTabSelector : selectors.buyTabSelector;
    const sideNode = querySelectorSafe(sideSelector);
    if (!sideNode || !isVisible(sideNode)) {
      trace.push({ step: "side", ok: false, detail: order.side });
      return reject(order.side === "sell" ? "Sat kontrolü bulunamadı" : "Al kontrolü bulunamadı");
    }
    sideNode.click();
    trace.push({ step: "side", ok: true, detail: order.side === "sell" ? "Sat seçildi" : "Al seçildi" });
    const amountNode = querySelectorSafe(selectors.amountInputSelector);
    if (!amountNode || !isVisible(amountNode)) {
      trace.push({ step: "amount", ok: false, detail: "Tutar alanı yok" });
      return reject("Tutar veya adet alanı bulunamadı");
    }
    const amountValue = String(order.notionalUsd);
    setNativeValue(amountNode, amountValue);
    const readBack = String(amountNode.value || "");
    const numeric = Number(String(readBack).replace(",", ".").replace(/[^\d.]/g, ""));
    if (!(numeric > 0) || Math.abs(numeric - Number(amountValue)) > 0.011) {
      trace.push({ step: "amount", ok: false, detail: readBack });
      return reject("Tutar alanı yazılan değeri tutmadı");
    }
    trace.push({ step: "amount", ok: true, detail: readBack });
    const priceNode = querySelectorSafe(selectors.priceSelector);
    const visiblePrice = parsePrice(priceNode ? cellText(priceNode) : "");
    if (!(order.expectedPrice > 0) || !(visiblePrice > 0)) {
      trace.push({ step: "price", ok: false, detail: "Fiyat okunamadı" });
      return reject("Görünen fiyat veya beklenen fiyat okunamadı");
    }
    const slip = Math.abs(visiblePrice - order.expectedPrice) / order.expectedPrice * 100;
    if (slip > Number(order.maxSlippagePercent)) {
      trace.push({ step: "price", ok: false, detail: `Sapma %${slip.toFixed(2)}` });
      return reject(`Fiyat sapması limiti aşıldı · %${slip.toFixed(2)} > %${order.maxSlippagePercent}`);
    }
    trace.push({ step: "price", ok: true, detail: `$${visiblePrice}` });
    const submitNode = querySelectorSafe(selectors.submitButtonSelector);
    if (!submitNode || !isVisible(submitNode)) {
      trace.push({ step: "submit", ok: false, detail: "Gönder düğmesi yok" });
      return reject("Emri Gönder düğmesi bulunamadı");
    }
    if (submitNode.disabled || submitNode.getAttribute("aria-disabled") === "true") {
      trace.push({ step: "submit", ok: false, detail: "Gönder düğmesi kapalı" });
      return reject("Emri Gönder düğmesi etkin değil");
    }
    trace.push({ step: "submit", ok: true, detail: "Gönder düğmesi hazır" });
    if (order.mode === "browser_dry_run") {
      trace.push({ step: "dry-run", ok: true, detail: "Gönder ve Onayla tıklanmadı" });
      return { status: "dry_run_ok", reason: "Dry-Run tamam · gönder tuşuna basılmadı", neden: "Dry-Run tamam · gönder tuşuna basılmadı", trace, clickedSubmit: false };
    }
    if (order.mode !== "browser_live") return reject("Tarayıcı emir kipi geçersiz");
    submitNode.click();
    trace.push({ step: "live-submit", ok: true, detail: "Emri Gönder tıklandı" });
    const confirmNode = querySelectorSafe(selectors.confirmButtonSelector);
    if (confirmNode && isVisible(confirmNode) && !confirmNode.disabled) {
      confirmNode.click();
      trace.push({ step: "confirm", ok: true, detail: "Onayla tıklandı" });
    }
    await new Promise(resolve => setTimeout(resolve, 400));
    return { status: "submitted", reason: "Tarayıcı emri gönderildi", neden: "Tarayıcı emri gönderildi", trace, clickedSubmit: true };
  }

  function sendSnapshot({ force = false } = {}) {
    if (!active) return;
    if (!force && document.hidden) return;
    lastSnapshotAt = Date.now();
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
    if (!active || timer || document.hidden) return;
    const elapsed = Date.now() - lastSnapshotAt;
    const wait = Math.max(CAPTURE_DEBOUNCE_MS, CAPTURE_MIN_GAP_MS - elapsed);
    timer = setTimeout(() => {
      timer = null;
      if (document.hidden) return;
      sendSnapshot();
    }, wait);
  }

  try {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "atlas:begin-capture") {
      active = true;
      lastPayloadByType.clear();
      lastCapturedAtByType.clear();
      if (observer) observer.disconnect();
      if (captureInterval) clearInterval(captureInterval);
      observer = new MutationObserver(scheduleCapture);
      observer.observe(document.body, { childList: true, subtree: true });
      captureInterval = setInterval(() => sendSnapshot({ force: true }), 10000);
      sendSnapshot({ force: true });
    }
    if (message?.type === "atlas:request-snapshot") {
      if (!active) {
        active = true;
        if (observer) observer.disconnect();
        if (captureInterval) clearInterval(captureInterval);
        observer = new MutationObserver(scheduleCapture);
        observer.observe(document.body, { childList: true, subtree: true });
        captureInterval = setInterval(() => sendSnapshot({ force: true }), 10000);
      }
      sendSnapshot({ force: true });
    }
    if (message?.type === "atlas:probe-order-panel") {
      try {
        const report = probeOrderPanel();
        sendRuntimeMessage({ type: "atlas:order-panel-probe", payload: report });
        sendResponse?.({ ok: true, report });
      } catch (error) {
        sendResponse?.({ ok: false, error: String(error?.message || "Al/Sat paneli taranamadı") });
      }
      return true;
    }
    if (message?.type === "atlas:execute-order") {
      executeBrowserOrder(message.order, message.schema).then(result => {
        sendRuntimeMessage({ type: "atlas:order-result", clientOrderId: message.order?.clientOrderId, result });
      }).catch(error => {
        sendRuntimeMessage({
          type: "atlas:order-result",
          clientOrderId: message.order?.clientOrderId,
          result: { status: "rejected", reason: String(error?.message || "Tarayıcı emri durduruldu"), neden: "Tarayıcı emri durduruldu", trace: [] }
        });
      });
      return;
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
