(() => {
  if (location.origin !== "https://atlas.getmidas.com") return;
  if (globalThis.__atlasTradingBridgeInstalled) return;
  globalThis.__atlasTradingBridgeInstalled = true;

  let timer;
  let idleHandle = null;
  let idleHandleIsTimeout = false;
  let pendingSnapshot = null;
  let active = false;
  const lastPayloadByType = new Map();
  const lastCapturedAtByType = new Map();

  function isInvalidatedError(err) {
    return /Extension context invalidated/i.test(String(err?.message || err || ""));
  }

  function cancelIdleSnapshot() {
    if (idleHandle == null) return;
    if (idleHandleIsTimeout) clearTimeout(idleHandle);
    else if (typeof cancelIdleCallback === "function") cancelIdleCallback(idleHandle);
    idleHandle = null;
    pendingSnapshot = null;
  }

  function teardownInvalidated() {
    active = false;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
    cancelIdleSnapshot();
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
  const cellText = cell => (cell?.textContent || "").replace(/\s+/g, " ").trim().slice(0, 128);
  const CAPTURE_MIN_GAP_MS = 8000;
  const TEXT_NODE_VISIT_CAP = 2500;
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

  const WATCHLIST_TITLES = ["takip listesi", "takip listesi sec", "takip ettiklerim", "watchlist"];
  const WATCHLIST_ROOT_SELECTOR = "h1, h2, h3, h4, [role='heading'], [role='combobox'], [aria-label=\"Takip listesi seç\"], header, [role='toolbar']";
  const TOOLBAR_LABEL_SELECTOR = "h1, h2, h3, h4, [role='heading'], button, [role='combobox'], [role='columnheader'], header, [role='toolbar']";
  const HEADER_SCAN_SELECTOR = "th, [role='columnheader'], header, thead, [data-slot*='header']";
  const SNAPSHOT_BUDGET_MS = 20;
  const SNAPSHOT_NODE_CAP = 12000;
  const WATCHLIST_LABEL_CAP = 64;
  const WATCHLIST_DESCENDANT_CAP = 1500;
  let snapshotStartedAt = 0;
  let snapshotVisited = 0;
  let watchlistRootsCache = null;
  let watchlistModuleMemo = new WeakMap();
  let toolbarLabelMemo = new WeakMap();

  function snapshotNow() {
    return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
  }

  function beginSnapshotPass() {
    snapshotStartedAt = snapshotNow();
    snapshotVisited = 0;
    watchlistRootsCache = null;
    watchlistModuleMemo = new WeakMap();
    toolbarLabelMemo = new WeakMap();
  }

  function snapshotBudgetExceeded() {
    return snapshotStartedAt > 0 && ((snapshotNow() - snapshotStartedAt) > SNAPSHOT_BUDGET_MS || snapshotVisited > SNAPSHOT_NODE_CAP);
  }

  function noteVisit(count = 1) {
    snapshotVisited += count;
    return snapshotBudgetExceeded();
  }

  function queryAllFrom(root, selector) {
    try { return Array.from(root?.querySelectorAll?.(selector) || []); } catch { return []; }
  }

  function forEachNode(list, visit, cap = Number.POSITIVE_INFINITY) {
    let count = 0;
    for (const node of list || []) {
      if (count >= cap) break;
      visit(node, count);
      count += 1;
    }
    return count;
  }

  function isInside(root, element) {
    if (!root || !element) return false;
    if (typeof root.contains === "function") return root.contains(element);
    let current = element;
    while (current) {
      if (current === root) return true;
      current = current.parentElement;
    }
    return false;
  }

  function ownLabel(element) {
    const aria = element.getAttribute?.("aria-label");
    if (aria && aria.trim().length <= 48) return aria;
    const text = (element.textContent || "").trim();
    if (text && text.length <= 48) return text;
    return "";
  }

  function collectDescendants(root, cap = WATCHLIST_DESCENDANT_CAP, { budget = true } = {}) {
    const out = [];
    const stack = [...(root?.children || [])].reverse();
    while (stack.length && out.length < cap) {
      if (budget && noteVisit()) break;
      const node = stack.pop();
      out.push(node);
      const children = [...(node.children || [])].reverse();
      for (const child of children) stack.push(child);
    }
    return out;
  }

  function labelsIndicateWatchlist(labels) {
    if (labels.some(value => WATCHLIST_TITLES.includes(value))) return true;
    const assetCount = labels.some(value => /^(?:varlik|asset) \d+$/.test(value));
    const hasPrice = labels.some(value => ["fiyat", "price"].includes(value));
    const periods = ["gunluk", "haftalik", "aylik"].every(period => labels.some(value => value === period || value === `% ${period}`));
    const portfolioField = labels.some(value => /^(?:adet|miktar|quantity|shares|pozisyon|position|ort maliyet|ortalama maliyet|average cost)(?: |$)/.test(value));
    return Boolean(assetCount && hasPrice && periods && !portfolioField);
  }

  function considerToolbarNode(node, labels, seen) {
    if (!node || seen.has(node) || labels.length >= WATCHLIST_LABEL_CAP) return;
    seen.add(node);
    const raw = ownLabel(node);
    if (!raw || !isVisible(node)) return;
    labels.push(normalize(raw));
  }

  function toolbarLabels(root) {
    if (!root) return [];
    if (toolbarLabelMemo.has(root)) return toolbarLabelMemo.get(root);
    const labels = [];
    const seen = new Set();
    forEachNode(queryAllFrom(root, TOOLBAR_LABEL_SELECTOR), node => {
      considerToolbarNode(node, labels, seen);
    }, WATCHLIST_LABEL_CAP * 2);
    const shells = [];
    forEachNode(queryAllFrom(root, "header, [role='toolbar']"), shell => shells.push(shell), 8);
    if (root.tagName === "HEADER" || root.getAttribute?.("role") === "toolbar") shells.unshift(root);
    for (const shell of shells) {
      for (const child of [...(shell.children || [])].slice(0, 24)) {
        considerToolbarNode(child, labels, seen);
        for (const grand of [...(child.children || [])].slice(0, 8)) considerToolbarNode(grand, labels, seen);
      }
    }
    toolbarLabelMemo.set(root, labels);
    return labels;
  }

  function moduleRootFromMarker(marker) {
    let current = marker?.parentElement || marker;
    let chosen = current;
    for (let depth = 0; current && current !== document.body && depth < 12; depth += 1, current = current.parentElement) {
      const rect = current.getBoundingClientRect?.() || { width: 0, height: 0 };
      if (rect.width >= 240 && rect.height >= 80) chosen = current;
      const parent = current.parentElement;
      if (!parent || parent === document.body) break;
      const parentRect = parent.getBoundingClientRect?.() || { width: 0, height: 0 };
      if (chosen && chosen !== marker && parentRect.height > Math.max(rect.height * 1.8, 700) && parentRect.width >= rect.width) break;
    }
    return chosen && chosen !== document.body ? chosen : null;
  }

  function findWatchlistRoots() {
    if (watchlistRootsCache) return watchlistRootsCache;
    const markers = [];
    const seenMarkers = new Set();
    const considerMarker = node => {
      if (!node || seenMarkers.has(node) || markers.length >= 16) return;
      const raw = ownLabel(node);
      if (!raw) return;
      const value = normalize(raw);
      if (WATCHLIST_TITLES.includes(value) || /^(?:varlik|asset) \d+$/.test(value)) {
        seenMarkers.add(node);
        markers.push(node);
      }
    };
    forEachNode(queryAllFrom(document, WATCHLIST_ROOT_SELECTOR), node => {
      considerMarker(node);
    }, 200);
    forEachNode(queryAllFrom(document, "header, [role='toolbar']"), header => {
      considerMarker(header);
      for (const node of collectDescendants(header, 40, { budget: false })) considerMarker(node);
    }, 24);
    const roots = [];
    const seenRoots = new Set();
    for (const marker of markers) {
      if (!isVisible(marker) && !WATCHLIST_TITLES.includes(normalize(ownLabel(marker)))) continue;
      const root = moduleRootFromMarker(marker);
      if (!root || seenRoots.has(root)) continue;
      if (!labelsIndicateWatchlist(toolbarLabels(root)) && !WATCHLIST_TITLES.includes(normalize(ownLabel(marker)))) continue;
      seenRoots.add(root);
      roots.push(root);
      if (roots.length >= 8) break;
    }
    watchlistRootsCache = roots;
    return roots;
  }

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

  function considerLabelElement(element, wanted, result, seen) {
    if (!element || seen.has(element)) return;
    const raw = (element.textContent || "").trim();
    if (!raw || raw.length > 32) return;
    if ((element.children || []).length > 1) return;
    const label = wanted.get(normalize(raw));
    if (!label) return;
    if (!isVisible(element)) return;
    seen.add(element);
    result[label].push(element);
  }

  function collectShortTextParents(root, cap = TEXT_NODE_VISIT_CAP) {
    const parents = [];
    const seen = new Set();
    const visitCap = Math.max(1, cap);
    if (typeof document.createTreeWalker === "function") {
      const walkerRoot = root === document ? document.body : root;
      if (!walkerRoot) return parents;
      const showText = typeof NodeFilter !== "undefined" ? NodeFilter.SHOW_TEXT : 4;
      const walker = document.createTreeWalker(walkerRoot, showText);
      let visited = 0;
      let node = walker.nextNode();
      while (node && visited < visitCap) {
        visited += 1;
        const value = (node.nodeValue || "").trim();
        if (value && value.length <= 32) {
          const parent = node.parentElement;
          if (parent && !seen.has(parent)) {
            seen.add(parent);
            parents.push(parent);
          }
        }
        node = walker.nextNode();
      }
      return parents;
    }
    const start = root === document ? document.body : root;
    const stack = [];
    for (const child of start?.children || []) stack.push(child);
    let visited = 0;
    while (stack.length && visited < visitCap) {
      const element = stack.pop();
      visited += 1;
      const children = element?.children || [];
      if (!children.length) {
        const value = (element.textContent || "").trim();
        if (value && value.length <= 32 && !seen.has(element)) {
          seen.add(element);
          parents.push(element);
        }
        continue;
      }
      for (let index = children.length - 1; index >= 0; index -= 1) stack.push(children[index]);
    }
    return parents;
  }

  function exactTextNodeMap(root, labels) {
    const wanted = new Map(labels.map(label => [normalize(label), label]));
    const result = Object.fromEntries(labels.map(label => [label, []]));
    const seen = new Set();
    if (root === document) {
      forEachNode(queryAllFrom(document, HEADER_SCAN_SELECTOR), container => {
        if (noteVisit()) return;
        considerLabelElement(container, wanted, result, seen);
        for (const child of collectDescendants(container, 80, { budget: false })) {
          considerLabelElement(child, wanted, result, seen);
        }
      });
      for (const parent of collectShortTextParents(document, TEXT_NODE_VISIT_CAP)) {
        if (noteVisit()) break;
        considerLabelElement(parent, wanted, result, seen);
      }
    } else {
      for (const element of collectDescendants(root, WATCHLIST_DESCENDANT_CAP, { budget: true })) {
        considerLabelElement(element, wanted, result, seen);
      }
    }
    for (const label of labels) {
      const ranked = result[label].map(element => {
        const rect = element.getBoundingClientRect();
        return { element, area: rect.width * rect.height };
      });
      ranked.sort((a, b) => a.area - b.area);
      result[label] = ranked.map(item => item.element);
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
      if (snapshotBudgetExceeded()) return null;
      let root = symbolNode.parentElement;
      for (let depth = 0; root && root !== document.body && depth < 8; depth += 1, root = root.parentElement) {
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
              const cellRects = cells
                .map(element => ({ element, rect: element.getBoundingClientRect() }))
                .filter(item => item.rect.width > 0 && item.rect.height > 0);
              const valuesByField = {};
              for (const header of headerInfo) {
                const cell = cellRects
                  .slice()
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
      }
    }
    return null;
  }

  function extractVisibleTable() {
    return extractSemanticTable() || extractRenderedAtlasGrid();
  }

  function isWatchlistModule(element) {
    if (!element) return false;
    if (watchlistModuleMemo.has(element)) return watchlistModuleMemo.get(element);
    const roots = findWatchlistRoots();
    let matched = roots.some(root => isInside(root, element));
    if (!matched) {
      let current = element;
      for (let depth = 0; current && current !== document.body && depth < 12; depth += 1, current = current.parentElement) {
        if (snapshotBudgetExceeded()) break;
        if (labelsIndicateWatchlist(toolbarLabels(current))) {
          matched = true;
          break;
        }
      }
    }
    watchlistModuleMemo.set(element, matched);
    return matched;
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
    const roots = findWatchlistRoots();
    if (!roots.length) return null;
    const leafNodes = [];
    for (const root of roots) {
      for (const element of collectDescendants(root, WATCHLIST_DESCENDANT_CAP, { budget: false })) {
        if ((element.children || []).length === 0) leafNodes.push(element);
      }
    }
    const priceNodes = leafNodes.filter(element => {
      const label = normalize(element.getAttribute("aria-label"));
      const rendered = cellText(element);
      if (!(/^(son fiyat|last price|price)\s+/.test(label) || /^(?:[$€£]\s*|USD\s*|TRY\s*|₺\s*)\d/.test(rendered))) return false;
      return isVisible(element);
    });
    // Atlas may render symbols as a different leaf element than span/div.
    const symbolNodes = leafNodes.filter(element => {
      if (!/^[A-Z][A-Z0-9.-]{0,11}$/.test(cellText(element).toUpperCase())) return false;
      return isVisible(element);
    });
    const rows = [];
    const seenSymbols = new Set();
    const periodCache = new Map();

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
      const root = roots.find(candidate => isInside(candidate, element)) || element;
      if (periodCache.has(root)) return periodCache.get(root);
      const periods = [];
      for (const node of queryAllFrom(root, "button, [role='columnheader']")) {
        if (!isVisible(node)) continue;
        const label = cellText(node);
        const period = map(label);
        if (period) periods.push({ label, period });
      }
      periodCache.set(root, periods);
      return periods;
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
      if (!row || !roots.some(root => isInside(root, row))) continue;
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
      const percentValues = collectDescendants(row, 80, { budget: false }).filter(element => (element.children || []).length === 0 && isVisible(element)).map(cellText).filter(value => /^[+−-]?\s*\d+(?:[.,]\d+)?\s*%$/.test(value));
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
      const symbols = [];
      for (const symbolNode of root.querySelectorAll('[data-slot="split-table-row"] [data-column-id="symbol"]')) {
        if (isVisible(symbolNode)) symbols.push(symbolNode);
      }
      const symbolTops = symbols.map(symbolNode => ({
        symbol: cellText(symbolNode),
        top: symbolNode.parentElement?.getBoundingClientRect().top
      }));
      const rows = [];
      for (const row of root.querySelectorAll('[data-slot="split-table-row"]')) {
        const price = row.querySelector('[data-column-id="last"]');
        if (!price || !isVisible(price)) continue;
        const rowTop = row.getBoundingClientRect().top;
        const aligned = symbolTops.filter(item => Math.abs(item.top - rowTop) <= 2);
        if (aligned.length !== 1) continue;
        const symbol = aligned[0].symbol;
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

  function isDynamicDomId(id) {
    const value = String(id || "");
    return /^radix[-_]/i.test(value) || /(?:^|[\s"'#])radix-/i.test(value) || /^_r_/i.test(value) || /_r_[a-z0-9]+_/i.test(value);
  }

  function isGenericSelector(selector) {
    return /^(button|input|span|div|a|form|label|textarea|select)$/i.test(String(selector || "").trim());
  }

  function adjacentChartSymbolSelector(element) {
    const parent = element.parentElement;
    if (!parent?.children) return "";
    const kids = [...parent.children];
    const index = kids.indexOf(element);
    if (index < 0) return "";
    const tag = element.tagName.toLowerCase();
    const next = kids[index + 1];
    const prev = kids[index - 1];
    if (next?.getAttribute?.("data-chart-instrument-price") != null) return `${tag}:has(+ [data-chart-instrument-price])`;
    if (prev?.getAttribute?.("data-chart-instrument-price") != null) return `[data-chart-instrument-price] + ${tag}`;
    return "";
  }

  const ORDER_PANEL_TICKER_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/;
  const SYMBOL_STOPWORDS = /^(adet|tutar|limit|piyasa|al|sat|alis|satis|buy|sell|emir|ara|usd|lot|gizle|arama|varlik|fiyat|pozisyon|tam ekran)$/;
  const BLOCKED_SYMBOL_HANDLES = new Set(["feedback-dismiss", "global-search-open"]);
  const AMOUNT_INPUT_SELECTORS = [
    `[data-state="active"] form input[placeholder="0"]`,
    `[role="tabpanel"][data-state="active"] form input[placeholder="0"]`,
    `form:has([data-gtm-handle="order-submit"]) input[placeholder="0"]`
  ];

  function isOrderPanelTicker(text) {
    const raw = String(text || "").trim();
    if (!ORDER_PANEL_TICKER_PATTERN.test(raw)) return false;
    if (SYMBOL_STOPWORDS.test(normalize(raw))) return false;
    return true;
  }

  function isPortfolioSummaryText(text) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    if (!value) return false;
    const dollars = value.match(/\$/g) || [];
    if (dollars.length >= 2) return true;
    if (/^\d+\s*\$/.test(value)) return true;
    if (value.length > 24 && /\$/.test(value) && /%/.test(value)) return true;
    return false;
  }

  function isSingleInstrumentPriceText(text) {
    const value = String(text || "").replace(/\s+/g, " ").trim();
    if (!value || value.length > 24 || isPortfolioSummaryText(value)) return false;
    if ((value.match(/\$/g) || []).length > 1) return false;
    return /^\$?\s*\d+(?:[.,]\d+)?$/.test(value);
  }

  function parsePrice(value) {
    const match = String(value || "").replace(",", ".").match(/(\d+(?:\.\d+)?)/);
    const price = match ? Number(match[1]) : NaN;
    return Number.isFinite(price) && price > 0 ? price : null;
  }

  function hasPositivePriceText(text) {
    return parsePrice(text) > 0;
  }

  function isZeroLikeAmountPlaceholder(value) {
    return /^\$?\s*0(?:[.,]0+)?$/.test(String(value || "").trim());
  }

  function nearbyLooksLikePriceField(hint) {
    return /\b(limit|fiyat|fiyati|price|stop)\b/.test(hint);
  }

  function nearbyLooksLikeAmountField(hint) {
    return /\b(tutar|adet|miktar|alinabilir|satilabilir|usd)\b/.test(hint);
  }

  function isBlockedSymbolCandidate(candidate) {
    const handle = String(candidate?.dataGtmHandle || "");
    const selector = String(candidate?.selector || "");
    if (BLOCKED_SYMBOL_HANDLES.has(handle)) return true;
    if (/feedback-dismiss|global-search-open/.test(selector)) return true;
    return SYMBOL_STOPWORDS.test(normalize(candidate?.text || ""));
  }

  function amountInputSelectorFor(element) {
    if (element.getAttribute("placeholder") !== "0") return "";
    const form = element.closest?.("form");
    if (!form) return `input[placeholder="0"]`;
    if (form.closest?.('[data-state="active"]') || form.closest?.('[role="tabpanel"][data-state="active"]')) {
      return `[data-state="active"] form input[placeholder="0"]`;
    }
    if (form.querySelector?.('[data-gtm-handle="order-submit"]')) {
      return `form:has([data-gtm-handle="order-submit"]) input[placeholder="0"]`;
    }
    return `form input[placeholder="0"]`;
  }

  function limitPriceSelectorFor(element) {
    if (element.tagName !== "INPUT" && element.tagName !== "TEXTAREA") return "";
    const hint = normalize(nearbyInputText(element));
    if (!/\blimit\b/.test(hint) && !/\bfiyat\b/.test(hint)) return "";
    if (element.getAttribute("placeholder") === "0") return "";
    const mode = String(element.getAttribute("inputmode") || element.inputMode || "").toLowerCase();
    if (mode === "numeric" || mode === "decimal") {
      return `form input[inputmode="${mode}"]:not([placeholder="0"])`;
    }
    return `form input:not([placeholder="0"])`;
  }

  function stableSelector(element) {
    const testId = element.getAttribute("data-testid") || element.getAttribute("data-test-id");
    if (testId) return `[data-testid="${cssEscape(testId)}"]`;
    if (element.getAttribute("data-chart-instrument-price") != null) return `[data-chart-instrument-price]`;
    const gtm = element.getAttribute("data-gtm-handle");
    if (gtm === "order-side-switch") {
      const id = String(element.id || "");
      const label = normalize(cellText(element) || element.getAttribute("aria-label") || "");
      if (id.endsWith("-trigger-buy") || label === "al") return `[data-gtm-handle="order-side-switch"][id$="-trigger-buy"]`;
      if (id.endsWith("-trigger-sell") || label === "sat") return `[data-gtm-handle="order-side-switch"][id$="-trigger-sell"]`;
    }
    if (gtm === "order-submit") return `[data-gtm-handle="order-submit"]`;
    if (gtm === "multi-mode-input-cycle") return `[data-gtm-handle="multi-mode-input-cycle"]`;
    if (gtm && gtm !== "global-search-open") return `[data-gtm-handle="${cssEscape(gtm)}"]`;
    const amountSelector = element.tagName === "INPUT" || element.tagName === "TEXTAREA" ? amountInputSelectorFor(element) : "";
    if (amountSelector) return amountSelector;
    const limitSelector = element.tagName === "INPUT" || element.tagName === "TEXTAREA" ? limitPriceSelectorFor(element) : "";
    if (limitSelector) return limitSelector;
    const chartSymbol = adjacentChartSymbolSelector(element);
    if (chartSymbol) return chartSymbol;
    if (element.id && !isDynamicDomId(element.id) && /^[A-Za-z][\w:-]*$/.test(element.id)) return `#${element.id}`;
    const tag = element.tagName.toLowerCase();
    const aria = element.getAttribute("aria-label");
    if (aria) return `${tag}[aria-label="${cssEscape(aria)}"]`;
    const placeholder = element.getAttribute("placeholder");
    if (placeholder) return `${tag}[placeholder="${cssEscape(placeholder)}"]`;
    const parent = element.parentElement;
    if (!parent) return `${tag}:nth-of-type(1)`;
    const siblings = [...parent.children].filter(child => child.tagName === element.tagName);
    const index = siblings.indexOf(element) + 1;
    const parentSelector = stableSelector(parent);
    if (!parentSelector || isGenericSelector(parentSelector) || isDynamicDomId(parent.id)) {
      return `${tag}:nth-of-type(${Math.max(1, index)})`;
    }
    return `${parentSelector} > ${tag}:nth-of-type(${Math.max(1, index)})`;
  }

  const PROBE_INTERACTIVE_SELECTOR = "button, input, textarea, select, [role='tab'], [role='button'], [role='textbox'], [role='spinbutton'], [data-testid], [data-gtm-handle], [data-chart-instrument-price], [role='status'], [role='alert']";
  const PROBE_PANEL_SELECTOR = "form, [role='dialog'], [aria-modal='true']";
  const PROBE_PANEL_HEADER_SELECTOR = "label, h1, h2, h3, [role='heading'], [data-testid], [data-gtm-handle], [data-chart-instrument-price]";
  const ORDER_SIDE_LABEL = /^(al|sat|alis|satis|piyasa|limit|buy|sell|market)$/;

  function queryAll(selector, root = document) {
    try { return Array.from(root?.querySelectorAll?.(selector) || []); } catch { return []; }
  }

  function collectOpenShadowRoots(scope) {
    const roots = [];
    const hosts = queryAll("button, input, textarea, select, form, [role='dialog'], [aria-modal='true'], [data-testid], [data-gtm-handle]", scope);
    for (const host of hosts) {
      if (host.shadowRoot) roots.push(host.shadowRoot);
      for (const child of queryAll("button, input, textarea, select, form, [data-testid], [data-gtm-handle]", host)) {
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

  function orderPanelLooksComplete(node) {
    if (!node) return false;
    const hasSide = queryAll('[data-gtm-handle="order-side-switch"]', node).length > 0
      || [...queryAll("button, [role='tab'], [role='button']", node)].some(isOrderSideControl);
    const hasSubmit = queryAll('[data-gtm-handle="order-submit"]', node).length > 0;
    const hasAmount = queryAll('input[placeholder="0"], input, textarea, [role="textbox"], [role="spinbutton"]', node).length > 0;
    return Boolean(hasSide && (hasSubmit || hasAmount));
  }

  function findActiveOrderPanelContainer(scopes = collectProbeScopes()) {
    const markers = queryAllScopes('[data-gtm-handle="order-submit"], [data-gtm-handle="order-side-switch"]', scopes)
      .filter(element => isVisible(element) || element.getAttribute?.("data-gtm-handle"));
    let chosen = null;
    for (const marker of markers) {
      let current = marker.parentElement;
      for (let depth = 0; current && current !== document.body && depth < 14; depth += 1, current = current.parentElement) {
        if (!orderPanelLooksComplete(current)) continue;
        chosen = current;
        const role = current.getAttribute?.("role");
        if (role === "dialog" || current.getAttribute?.("aria-modal") === "true" || current.tagName === "ASIDE") {
          return current;
        }
        const parent = current.parentElement;
        if (!parent || parent === document.body) break;
        const parentText = String(parent.textContent || "").replace(/\s+/g, " ").trim();
        if (isPortfolioSummaryText(parentText) || parentText.length > 2400) break;
        if (!orderPanelLooksComplete(parent)) break;
      }
    }
    return chosen;
  }

  function findOrderPanelRoots(scopes) {
    const active = findActiveOrderPanelContainer(scopes);
    if (active) return [active];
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

  function collectPanelDescendants(root, cap = 400) {
    const out = [];
    const stack = [...(root?.children || [])].reverse();
    while (stack.length && out.length < cap) {
      const node = stack.pop();
      out.push(node);
      const children = [...(node.children || [])].reverse();
      for (const child of children) stack.push(child);
    }
    return out;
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
    if (element.previousElementSibling) bits.push(cellText(element.previousElementSibling).slice(0, 80));
    if (element.parentElement) bits.push(cellText(element.parentElement).slice(0, 80));
    return bits.filter(Boolean).join(" ").slice(0, 128);
  }

  function elementInOrderPanel(element, panels) {
    return panels.some(panel => panel === element || panel.contains?.(element));
  }

  function fieldHintText(candidate) {
    return normalize([candidate.nearbyText, candidate.ariaLabel, candidate.placeholder, candidate.name, candidate.text].filter(Boolean).join(" "));
  }

  function isPriceLikeOrderInput(candidate) {
    const numericInput = candidate.tag === "input" || candidate.role === "textbox" || candidate.role === "spinbutton";
    return numericInput && /\b(limit|fiyat|price|stop)\b/.test(fieldHintText(candidate));
  }

  function classifyProbeCandidate(candidate) {
    const stableId = candidate.id && !isDynamicDomId(candidate.id) ? candidate.id : "";
    const blob = normalize([candidate.text, candidate.ariaLabel, candidate.placeholder, candidate.dataTestId, candidate.dataGtmHandle, candidate.nearbyText, candidate.name, stableId, candidate.inputMode, candidate.type].filter(Boolean).join(" "));
    const kinds = [];
    const chartTrigger = candidate.dataGtmHandle === "chart-buy" || candidate.dataGtmHandle === "chart-sell";
    const priceLikeInput = isPriceLikeOrderInput(candidate);
    const text = String(candidate.text || "").trim();
    if (!isBlockedSymbolCandidate(candidate) && isOrderPanelTicker(text)) kinds.push("symbol");
    const sideId = String(candidate.id || "");
    if (candidate.dataGtmHandle === "order-side-switch" && (sideId.endsWith("-trigger-buy") || normalize(text) === "al")) kinds.push("buy");
    if (candidate.dataGtmHandle === "order-side-switch" && (sideId.endsWith("-trigger-sell") || normalize(text) === "sat")) kinds.push("sell");
    if (blob === "al" || blob === "alis" || blob === "buy" || (/\bal\b/.test(blob) && blob.length <= 24 && !/\bsat\b/.test(blob))) kinds.push("buy");
    if (blob === "sat" || blob === "satis" || blob === "sell" || (/\bsat\b/.test(blob) && blob.length <= 24)) kinds.push("sell");
    if (/\bpiyasa\b/.test(blob) || blob === "market") kinds.push("marketType");
    if (blob === "limit" || (/\blimit\b/.test(blob) && blob.length <= 24)) kinds.push("limitType");
    const amountHint = !priceLikeInput && (/\b(tutar|adet|miktar|lot|usd|amount|quantity|qty)\b/.test(blob) || blob === "$" || /\$/.test(candidate.placeholder || candidate.ariaLabel || candidate.nearbyText || ""));
    const priceHint = priceLikeInput || /\b(fiyat|price)\b/.test(blob) || String(candidate.selector || "") === "[data-chart-instrument-price]";
    const numericInput = (candidate.tag === "input" || candidate.role === "textbox" || candidate.role === "spinbutton")
      && (["", "text", "number", "tel"].includes(String(candidate.type || "text").toLowerCase()) || candidate.inputMode === "decimal" || candidate.inputMode === "numeric");
    if (amountHint) kinds.push("amount");
    if (!priceLikeInput && numericInput && (amountHint || candidate.inOrderPanel || candidate.inputMode === "decimal" || candidate.inputMode === "numeric")) {
      if (priceHint && !amountHint && !candidate.inOrderPanel) {
        if (!kinds.includes("price")) kinds.push("price");
      } else if (!kinds.includes("amount")) {
        kinds.push("amount");
      }
    }
    const chartPriceNode = String(candidate.selector || "") === "[data-chart-instrument-price]";
    if (chartPriceNode || (!isPortfolioSummaryText(candidate.text) && (priceLikeInput || (isSingleInstrumentPriceText(candidate.text) && hasPositivePriceText(candidate.text)) || (priceHint && candidate.inOrderPanel && hasPositivePriceText(candidate.text))))) {
      kinds.push("price");
    }
    if (candidate.dataGtmHandle === "order-submit" || /\b(emri gonder|emir gonder|emir ver|gonder|submit|alis emri|satis emri|devam)\b/.test(blob)) kinds.push("submit");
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
    const candidates = [];
    const seen = new Set();
    const visitProbeNode = element => {
      if (candidates.length >= 80) return;
      if (!isVisible(element)) return;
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
      if (element.getAttribute?.("data-chart-instrument-price") != null) return;
      const kinds = classifyProbeCandidate(candidate);
      if (!kinds.length) return;
      const key = `${candidate.selector}|${candidate.text}|${kinds.join(",")}`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ ...candidate, kinds });
    };
    const addChartInstrumentPrice = priceNode => {
      if (candidates.length >= 80 || !priceNode) return;
      if (!isVisible(priceNode) && !(parsePrice(cellText(priceNode)) > 0)) return;
      const tag = priceNode.tagName.toLowerCase();
      const candidate = {
        tag,
        text: cellText(priceNode),
        ariaLabel: priceNode.getAttribute("aria-label"),
        placeholder: priceNode.getAttribute("placeholder"),
        dataTestId: priceNode.getAttribute("data-testid") || priceNode.getAttribute("data-test-id"),
        dataGtmHandle: priceNode.getAttribute("data-gtm-handle"),
        role: priceNode.getAttribute("role"),
        type: priceNode.getAttribute("type") || priceNode.type || null,
        inputMode: priceNode.getAttribute("inputmode") || priceNode.inputMode || null,
        name: priceNode.getAttribute("name") || priceNode.name || null,
        id: priceNode.id || null,
        nearbyText: null,
        inOrderPanel: elementInOrderPanel(priceNode, panels),
        selector: "[data-chart-instrument-price]"
      };
      const kinds = [...new Set(["price", ...classifyProbeCandidate(candidate)])];
      const key = `${candidate.selector}|${candidate.text}|price`;
      if (seen.has(key)) return;
      seen.add(key);
      candidates.push({ ...candidate, kinds });
    };
    const chartPriceNodes = queryAllScopes("[data-chart-instrument-price]", scopes);
    if (!chartPriceNodes.length) {
      const fallbackPrice = querySelectorSafe("[data-chart-instrument-price]");
      if (fallbackPrice) chartPriceNodes.push(fallbackPrice);
    }
    for (const priceNode of chartPriceNodes) {
      addChartInstrumentPrice(priceNode);
      const header = priceNode.parentElement;
      if (!header) continue;
      for (const node of [header, ...header.children || []]) {
        const text = cellText(node).trim();
        if (isOrderPanelTicker(text)) visitProbeNode(node);
      }
    }
    for (const element of queryAllScopes(PROBE_INTERACTIVE_SELECTOR, scopes)) visitProbeNode(element);
    for (const panel of panels) {
      for (const element of queryAll(PROBE_PANEL_HEADER_SELECTOR, panel)) visitProbeNode(element);
      for (const element of collectPanelDescendants(panel)) {
        if (!isVisible(element)) continue;
        const text = cellText(element).trim();
        if (isOrderPanelTicker(text) || (isSingleInstrumentPriceText(text) && hasPositivePriceText(text))) visitProbeNode(element);
        if (element.tagName === "INPUT" || element.tagName === "TEXTAREA") {
          const hint = normalize(nearbyInputText(element));
          if (/\blimit\b/.test(hint) || /\bfiyat\b/.test(hint) || /\bfiyati\b/.test(hint)) visitProbeNode(element);
        }
      }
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

  function readNodePrice(node) {
    if (!node) return "";
    if (node.tagName === "INPUT" || node.tagName === "TEXTAREA") return String(node.value || "");
    return cellText(node);
  }

  function nodeHasPositivePrice(node) {
    return Boolean(node) && parsePrice(readNodePrice(node)) > 0;
  }

  function fullText(node, max = 4000) {
    return String(node?.textContent || "").replace(/\s+/g, " ").trim().slice(0, max);
  }

  function textHasSymbolToken(text, symbol) {
    const needle = String(symbol || "").trim();
    if (!needle) return false;
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^A-Z0-9.-])${escaped}(?:[^A-Z0-9.-]|$)`).test(String(text || ""));
  }

  function visibleOrderSymbol(symbolNode, orderSymbol) {
    const wanted = String(orderSymbol || "").trim();
    if (!wanted) return "";
    if (symbolNode) {
      const nodeText = fullText(symbolNode, 240).trim();
      if (isOrderPanelTicker(nodeText) && nodeText === wanted) return nodeText;
      if (!/^gizle$/i.test(nodeText) && textHasSymbolToken(nodeText, wanted)) return wanted;
    }
    const panel = findActiveOrderPanelContainer();
    if (panel && textHasSymbolToken(fullText(panel), wanted)) return wanted;
    const chartPrice = querySelectorSafe("[data-chart-instrument-price]");
    const header = chartPrice?.parentElement;
    if (header && textHasSymbolToken(fullText(header), wanted)) return wanted;
    return "";
  }

  function isFormAmountInput(element) {
    if (!element || (element.tagName !== "INPUT" && element.tagName !== "TEXTAREA")) return false;
    const type = String(element.getAttribute?.("type") || element.type || "text").toLowerCase();
    const mode = String(element.getAttribute?.("inputmode") || element.inputMode || "").toLowerCase();
    return ["", "text", "number", "tel"].includes(type) || mode === "numeric" || mode === "decimal";
  }

  function fieldGroupHint(element) {
    const bits = [];
    const wrapped = element.closest?.("label");
    if (wrapped) bits.push(cellText(wrapped));
    if (element.previousElementSibling) bits.push(cellText(element.previousElementSibling).slice(0, 80));
    const parent = element.parentElement;
    if (parent && parent.tagName !== "FORM") bits.push(cellText(parent).slice(0, 80));
    bits.push(element.getAttribute?.("aria-label") || "");
    bits.push(element.getAttribute?.("placeholder") || "");
    return normalize(bits.filter(Boolean).join(" "));
  }

  function isLimitPriceInput(element) {
    if (!isFormAmountInput(element)) return false;
    const hint = fieldGroupHint(element);
    if (nearbyLooksLikeAmountField(hint)) return false;
    return nearbyLooksLikePriceField(hint);
  }

  function isAmountFieldInput(element) {
    if (!isFormAmountInput(element) || !isVisible(element) || isLimitPriceInput(element)) return false;
    const hint = fieldGroupHint(element);
    if (nearbyLooksLikeAmountField(hint)) return true;
    if (nearbyLooksLikePriceField(hint)) return false;
    return isZeroLikeAmountPlaceholder(element.getAttribute?.("placeholder"));
  }

  function findActiveOrderForm() {
    const activeForm = querySelectorSafe('[data-state="active"] form')
      || querySelectorSafe('[role="tabpanel"][data-state="active"] form');
    if (activeForm && isVisible(activeForm)) return activeForm;
    const toggleForm = visibleModeToggle()?.closest?.("form");
    if (toggleForm) return toggleForm;
    const submitForm = querySelectorSafe('[data-gtm-handle="order-submit"]')?.closest?.("form");
    if (submitForm) return submitForm;
    const panel = findActiveOrderPanelContainer();
    return panel?.querySelector?.("form") || null;
  }

  function amountInputNearModeToggle(form) {
    const toggle = (form && queryAll('[data-gtm-handle="multi-mode-input-cycle"]', form).find(node => isVisible(node)))
      || visibleModeToggle();
    if (!toggle) return null;
    let current = toggle.parentElement;
    for (let depth = 0; current && depth < 4; depth += 1, current = current.parentElement) {
      if (form && current !== form && !form.contains?.(current)) break;
      if (current.tagName !== "DIV" && current !== form) continue;
      const inputs = [...queryAll("input, textarea", current)].filter(node => isVisible(node) && isFormAmountInput(node) && !isLimitPriceInput(node));
      const preferred = inputs.find(isAmountFieldInput) || inputs.find(node => isZeroLikeAmountPlaceholder(node.getAttribute?.("placeholder"))) || inputs[0];
      if (preferred) return preferred;
      if (current === form) break;
    }
    return null;
  }

  function findAmountInputFallback() {
    const form = findActiveOrderForm();
    const nearToggle = amountInputNearModeToggle(form);
    if (nearToggle) return nearToggle;
    const roots = [form, findActiveOrderPanelContainer()].filter(Boolean);
    for (const root of roots) {
      const inputs = [...queryAll('input[inputmode="numeric"], input[inputmode="decimal"], input[type="text"], input[type="number"], input:not([type]), textarea', root)]
        .filter(node => isVisible(node) && isFormAmountInput(node) && !isLimitPriceInput(node));
      const preferred = inputs.find(node => nearbyLooksLikeAmountField(fieldGroupHint(node)))
        || inputs.find(isAmountFieldInput)
        || inputs.find(node => !nearbyLooksLikePriceField(fieldGroupHint(node)));
      if (preferred) return preferred;
    }
    return null;
  }

  function lookupAmountInput(selector, side) {
    const tried = [];
    const consider = value => {
      if (!value || tried.includes(value)) return null;
      tried.push(value);
      const node = querySelectorSafe(value);
      return node && isVisible(node) ? node : null;
    };
    let node = consider(selector);
    if (!node && side === "sell" && /-content-buy/.test(String(selector || ""))) {
      node = consider(String(selector).replace(/-content-buy/g, "-content-sell"));
    }
    if (!node) {
      for (const fallback of AMOUNT_INPUT_SELECTORS) {
        node = consider(fallback);
        if (node) break;
      }
    }
    if (!node && side === "sell") node = consider(`[id$="-content-sell"] form input[placeholder="0"]`);
    if (!node && side !== "sell") node = consider(`[id$="-content-buy"] form input[placeholder="0"]`);
    if (!node) node = findAmountInputFallback();
    return node;
  }

  async function resolveAmountInput(selector, side) {
    let node = lookupAmountInput(selector, side);
    if (node) return node;
    await waitMs(80);
    return lookupAmountInput(selector, side);
  }

  function resolvePriceNode(selector) {
    const usable = node => {
      if (!node || !nodeHasPositivePrice(node)) return false;
      if (node.tagName === "INPUT" || node.tagName === "TEXTAREA") return isVisible(node);
      return isVisible(node);
    };
    // The market price comes first: a saved selector may point at the limit price field.
    const chartPrice = querySelectorSafe("[data-chart-instrument-price]");
    if (usable(chartPrice)) return chartPrice;
    const direct = querySelectorSafe(selector);
    if (usable(direct)) return direct;
    const panel = findActiveOrderPanelContainer();
    const limitRoot = panel || document;
    for (const input of queryAll('form input[inputmode="numeric"], form input[inputmode="decimal"], form input[inputmode="numeric"]:not([placeholder="0"])', limitRoot)) {
      if (!usable(input) || isAmountFieldInput(input) || isZeroLikeAmountPlaceholder(input.getAttribute("placeholder"))) continue;
      const hint = normalize(nearbyInputText(input));
      if (nearbyLooksLikePriceField(hint) || /\blimit\b/.test(hint) || /\bfiyat\b/.test(hint)) return input;
    }
    if (panel) {
      for (const node of collectPanelDescendants(panel)) {
        const text = cellText(node);
        if (isVisible(node) && isSingleInstrumentPriceText(text) && hasPositivePriceText(text)) return node;
      }
    }
    return usable(direct) ? direct : (usable(chartPrice) ? chartPrice : null);
  }

  function waitMs(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  function visibleModeToggle() {
    const nodes = [];
    try { nodes.push(...document.querySelectorAll('[data-gtm-handle="multi-mode-input-cycle"]')); } catch {}
    return nodes.find(node => isVisible(node)) || null;
  }

  function amountModeSnapshot(toggle) {
    const aria = normalize(toggle?.getAttribute?.("aria-label") || "");
    const text = normalize(cellText(toggle));
    return {
      aria,
      text,
      adet: aria.includes("tutar") || text === "adet" || /\badet\b/.test(text),
      tutar: aria.includes("adet") || text === "tutar" || /\btutar\b/.test(text)
    };
  }

  async function ensureTutarMode(order, trace, reject) {
    if (!(Number(order?.notionalUsd) > 0)) return null;
    const toggle = visibleModeToggle();
    if (!toggle) {
      trace.push({ step: "amount-mode", ok: true, detail: "Adet/Tutar anahtarı yok" });
      return null;
    }
    const before = amountModeSnapshot(toggle);
    if (before.adet && !before.tutar) {
      toggle.click();
      await waitMs(150);
      const afterToggle = visibleModeToggle() || toggle;
      const after = amountModeSnapshot(afterToggle);
      if (!(after.tutar && !after.adet) && after.text !== "tutar" && !after.aria.includes("adet")) {
        trace.push({ step: "amount-mode", ok: false, detail: after.text || after.aria || "Tutar kipine geçilemedi" });
        return reject("Tutar kipine geçilemedi");
      }
      trace.push({ step: "amount-mode", ok: true, detail: "Adet → Tutar" });
      return afterToggle;
    }
    trace.push({ step: "amount-mode", ok: true, detail: "Tutar kipi hazır" });
    return toggle;
  }

  const CONFIRM_LABELS = new Set(["onayla", "onay", "emri onayla", "confirm"]);
  const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"]';
  const CONFIRM_TIMEOUT_MS = 3000;

  function visibleNodes(selector, root = document) {
    try { return [...root.querySelectorAll(selector)].filter(node => isVisible(node)); } catch { return []; }
  }

  // Only a dialog that opened after the submit click may be confirmed.
  function findConfirmButton(selector, before) {
    const configured = selector ? visibleNodes(selector) : [];
    const fromDialogs = visibleNodes(DIALOG_SELECTOR)
      .filter(dialog => !before.has(dialog))
      .flatMap(dialog => visibleNodes("button", dialog))
      .filter(button => CONFIRM_LABELS.has(normalize(cellText(button))));
    return [...configured, ...fromDialogs]
      .find(node => !node.disabled && node.getAttribute?.("aria-disabled") !== "true") || null;
  }

  async function confirmIfAsked(selectors, before, trace) {
    const deadline = Date.now() + CONFIRM_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await waitMs(200);
      const confirmNode = findConfirmButton(selectors.confirmButtonSelector, before);
      if (!confirmNode) continue;
      confirmNode.click();
      trace.push({ step: "confirm", ok: true, detail: "Onayla tıklandı" });
      return true;
    }
    return false;
  }

  // Atlas empties the amount once it takes an order; a card that keeps it may be showing an error.
  async function closeSubmittedCard(amountNode, trace) {
    const emptied = () => !(Number(String(amountNode.value || "").replace(/[^\d.]/g, "")) > 0);
    if (!await waitFor(emptied, CONFIRM_TIMEOUT_MS)) return;
    const close = visibleNodes('[data-gtm-handle="order-popover-close"]')[0];
    if (!close) return;
    close.click();
    trace.push({ step: "close-card", ok: true, detail: "Emir kartı kapatıldı" });
  }

  const NOTIFICATION_BUTTON = '[data-gtm-handle="nav-notification-center-open"]';
  const NOTIFICATION_TIMEOUT_MS = 2500;

  function visibleLimitPrice() {
    const form = querySelectorSafe('[data-gtm-handle="order-submit"]')?.closest?.("form");
    const input = form ? [...queryAll("input", form)].find(node => isVisible(node) && isLimitPriceInput(node)) : null;
    return input ? parsePrice(String(input.value || "")) : null;
  }

  // Opens the notification panel only long enough to copy this symbol's fill messages.
  async function readFillNotifications(symbol) {
    const bell = visibleNodes(NOTIFICATION_BUTTON)[0];
    if (!bell) return [];
    const openedHere = bell.getAttribute("aria-expanded") !== "true";
    if (openedHere) bell.click();
    const collect = () => visibleNodes("p")
      .map(node => fullText(node, 300))
      .filter(text => textHasSymbolToken(text, symbol) && /gerçekleşti/.test(text));
    const deadline = Date.now() + NOTIFICATION_TIMEOUT_MS;
    let texts = [];
    while (!texts.length && Date.now() < deadline) {
      await waitMs(150);
      texts = collect();
    }
    if (openedHere) document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    return texts.slice(0, 10);
  }

  const CHART_TRIGGER = "[data-chart-instrument-trigger]";
  const SEARCH_INPUT = '[data-gtm-handle="instrument-search-input-focus"]';
  const SEARCH_RESULT = '[data-gtm-handle="instrument-search-result-select"]';
  const ORDER_SUBMIT = '[data-gtm-handle="order-submit"]';
  const US_LISTING = /^(ARCA|NASDAQ|NYSE|AMEX|BATS)\b/;
  const NAVIGATION_TIMEOUT_MS = 4000;

  async function waitFor(read, timeoutMs = NAVIGATION_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs;
    let value = read();
    while (!value && Date.now() < deadline) {
      await waitMs(100);
      value = read();
    }
    return value || null;
  }

  function pressEscape() {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }

  function chartSymbol() {
    const trigger = visibleNodes(CHART_TRIGGER)[0];
    const label = trigger ? [...queryAll("span", trigger)][0] : null;
    return label ? cellText(label).trim() : "";
  }

  // Only a US listing whose ticker is exactly the wanted one; SOXS must never pass for SOXL.
  function exactSearchResults(symbol) {
    return visibleNodes(SEARCH_RESULT).filter(result => {
      const lines = [...queryAll("p", result)].map(node => cellText(node).trim());
      return lines[0] === symbol && US_LISTING.test(lines[1] || "");
    });
  }

  const CARD_CLOSE = '[data-gtm-handle="order-popover-close"], [data-slot="floating-popover-close"]';
  const isCrypto = node => node?.getAttribute?.("data-gtm-asset-vertical") === "crypto";

  // Atlas swaps the form for a spinner while a pair loads, so the card is found by its tabs, not by the submit button.
  const orderCard = () => visibleNodes('[data-slot="floating-popover-shell"]').find(card => visibleNodes("[role='tab']", card).length) || null;

  // The crypto card has no close handle of its own, only the shared close slot.
  async function closeOrderForm() {
    const formOpen = () => visibleNodes(ORDER_SUBMIT).length > 0 || orderCard() !== null;
    if (!formOpen()) return true;
    // Escape does not close the Atlas order card; its close button does.
    const close = visibleNodes(CARD_CLOSE)[0];
    if (close) close.click();
    else pressEscape();
    return Boolean(await waitFor(() => !formOpen()));
  }

  const VIEW_TAB = '[data-gtm-handle="dashboard-tab-switch"]';
  const VIEW_CREATE = '[data-gtm-handle="dashboard-create"]';
  const BOT_VIEW_KEY = "atlasConnectView";

  const viewId = tab => tab?.getAttribute("data-gtm-dashboard-id") || "";
  const viewTab = id => id ? visibleNodes(VIEW_TAB).find(tab => viewId(tab) === id) : null;

  function storedBotView(id) {
    try {
      if (id) window.localStorage.setItem(BOT_VIEW_KEY, id);
      return window.localStorage.getItem(BOT_VIEW_KEY) || "";
    } catch {
      return "";
    }
  }

  // Switches to a view and says what it holds: a chart, an empty grid, or something else.
  async function showView(id) {
    viewTab(id)?.click();
    await waitMs(400);
    const content = () => visibleNodes(CHART_TRIGGER)[0] ? "chart"
      : visibleNodes('[data-gtm-handle="empty-grid-template-select"]')[0] ? "empty" : "";
    return await waitFor(content, 2000) || "";
  }

  async function createView() {
    const create = visibleNodes(VIEW_CREATE)[0];
    if (!create) return "";
    const known = new Set(visibleNodes(VIEW_TAB).map(viewId));
    create.click();
    return viewId(await waitFor(() => visibleNodes(VIEW_TAB).find(tab => !known.has(viewId(tab)))));
  }

  // The bot's view is chosen once and then reused: one that already has a chart, else an empty one,
  // else a new one. With none of these the chart is added to the current view.
  async function openBotView(order, trace) {
    const current = viewId(visibleNodes(VIEW_TAB).find(tab => tab.getAttribute("data-gtm-active") === "true"));
    let target = viewId(viewTab(storedBotView()));
    if (!target) {
      let empty = "";
      for (const id of visibleNodes(VIEW_TAB).map(viewId).filter(id => id && id !== current)) {
        const held = await showView(id);
        if (held === "chart") { target = id; break; }
        if (held === "empty" && !empty) empty = id;
      }
      target = target || empty || await createView();
      if (!target) {
        if (current) await showView(current);
        return;
      }
      storedBotView(target);
    }
    await showView(target);
    if (current && current !== target) order.returnViewId = current;
    trace.push({ step: "view", ok: true, detail: "Bot görünümü açıldı" });
    await waitFor(() => visibleNodes(CHART_TRIGGER)[0] || visibleNodes('[data-gtm-handle="module-add-open"]')[0]);
  }

  // Atlas is a workspace of modules; without a chart there is nothing to search or order from.
  async function addChartModule(trace) {
    const open = visibleNodes('[data-gtm-handle="module-add-open"]')[0];
    if (!open) return null;
    open.click();
    const choice = await waitFor(() => visibleNodes('[data-gtm-handle="module-add-select"]')
      .find(node => cellText(node).trim().startsWith("Gelişmiş grafik")));
    if (!choice) {
      pressEscape();
      return "Atlas modül listesinde Gelişmiş grafik bulunamadı";
    }
    choice.click();
    if (!await waitFor(() => visibleNodes(CHART_TRIGGER)[0])) return "Atlas grafiği eklenemedi";
    trace.push({ step: "add-chart", ok: true, detail: "Gelişmiş grafik modülü eklendi" });
    return null;
  }

  // Brings the order's symbol onto the chart with its order form open. Returns a reason on failure.
  // Screens without a chart are left to the existing symbol check. Nothing here submits an order.
  async function openOrderSymbol(order, trace) {
    const symbol = String(order?.symbol || "");
    const formOpen = () => visibleNodes(ORDER_SUBMIT).length > 0;
    if (!visibleNodes(CHART_TRIGGER)[0] && !formOpen()) {
      await openBotView(order, trace);
    }
    if (!visibleNodes(CHART_TRIGGER)[0] && !formOpen()) {
      const failure = await addChartModule(trace);
      if (failure) return failure;
    }
    const trigger = visibleNodes(CHART_TRIGGER)[0];
    if (!trigger) {
      // Without this line a failure here looks like a plain symbol mismatch.
      const count = selector => visibleNodes(selector).length;
      if (!formOpen()) trace.push({ step: "add-chart", ok: false, detail: `grafik açılamadı · ${location.pathname || ""} · sekme ${count(VIEW_TAB)} · yeni görünüm ${count(VIEW_CREATE)} · modül ekle ${count('[data-gtm-handle="module-add-open"]')}` });
      return null;
    }
    if (chartSymbol() === symbol && formOpen()) return null;
    if (formOpen() || orderCard()) {
      if (!await closeOrderForm()) return "Açık emir formu kapatılamadı";
    }

    let instrumentId = null;
    if (chartSymbol() !== symbol) {
      trigger.click();
      const input = await waitFor(() => visibleNodes(SEARCH_INPUT)[0]);
      if (!input) return "Atlas arama penceresi açılamadı";
      setNativeValue(input, symbol);
      const found = await waitFor(() => {
        const results = exactSearchResults(symbol);
        return results.length ? results : null;
      });
      if (!found || found.length !== 1) {
        pressEscape();
        return found ? "Aramada birden fazla aynı sembol çıktı" : "Sembol Atlas aramasında bulunamadı";
      }
      instrumentId = found[0].getAttribute("data-gtm-instrument-id");
      found[0].click();
      if (!await waitFor(() => chartSymbol() === symbol)) return "Grafik aranan sembole geçmedi";
      // A click that arrives while the search popover is still closing is swallowed by Atlas.
      await waitFor(() => !visibleNodes(SEARCH_INPUT).length);
      await waitMs(400);
      trace.push({ step: "search", ok: true, detail: symbol });
    }

    // The buy/sell button carries the instrument id, which must agree with the chosen search result.
    const handle = order.side === "sell" ? "chart-sell" : "chart-buy";
    const openButton = await waitFor(() => {
      const buttons = visibleNodes(`[data-gtm-handle="${handle}"]`)
        .filter(button => !isCrypto(button))
        .filter(button => !instrumentId || button.getAttribute("data-gtm-instrument-id") === instrumentId);
      return buttons.length === 1 ? buttons[0] : null;
    });
    if (!openButton) return "Grafikte bu sembolün Al/Sat düğmesi tek olarak bulunamadı";
    openButton.click();
    if (!await waitFor(formOpen, 2000)) {
      openButton.click();
      if (!await waitFor(formOpen)) return "Emir formu açılamadı";
    }
    trace.push({ step: "open-form", ok: true, detail: order.side === "sell" ? "Sat formu açıldı" : "Al formu açıldı" });
    return null;
  }

  const NEXT_PAIR = '[aria-label="Sonraki işlem çiftine geç"]';
  const CRYPTO_PAIR = "TL";
  const AMOUNT_INPUT = '[data-state="active"] form input[placeholder="0"]';

  // "BTC/TL" from the chart header or the order card; empty when the pair cannot be read.
  function pairLabel(root) {
    const next = root ? visibleNodes(NEXT_PAIR, root)[0] : null;
    const quote = cellText(next);
    const base = cellText(next?.parentElement).slice(0, -quote.length || undefined).trim();
    // While Atlas animates the change both names are on screen ("TLUSD").
    return base && ["TL", "USD", "USDT"].includes(quote) ? `${base}/${quote}` : "";
  }

  // Atlas writes 2.590.383,50 for two and a half million.
  function parseTurkishNumber(value) {
    const match = String(value || "").match(/\d[\d.]*(?:,\d+)?/);
    return match ? Number(match[0].replace(/\./g, "").replace(",", ".")) : 0;
  }

  function cardPrice(quote) {
    const text = cellText(orderCard()?.querySelector('[data-slot="floating-popover-subtitle"]'));
    const shown = text.includes("USDT") ? "USDT" : text.includes("$") ? "USD" : text.includes("₺") ? "TL" : "";
    return shown === quote ? parseTurkishNumber(text) : 0;
  }

  // Steps the card once through its pairs, ending on the one it started with.
  async function readPairPrices() {
    const prices = {};
    for (let step = 0; step < 3; step += 1) {
      const label = await waitFor(() => pairLabel(orderCard())) || "";
      const quote = label.split("/")[1];
      if (!quote || quote in prices) break;
      prices[quote] = await waitFor(() => cardPrice(quote)) || 0;
      visibleNodes(NEXT_PAIR, orderCard())[0].click();
      if (!await waitFor(() => { const now = pairLabel(orderCard()); return now && now !== label; })) break;
    }
    return prices;
  }

  // Fills the crypto order form for a Dry-Run. It has no submit click at all.
  async function fillCryptoOrder(order, trace, reject) {
    const fail = (step, reason) => {
      trace.push({ step, ok: false, detail: reason });
      return reject(reason);
    };
    if (order.mode !== "browser_dry_run") return fail("asset-class", "Kripto için canlı emir kapalı");
    const pair = `${order.symbol}/${CRYPTO_PAIR}`;
    if (!await closeOrderForm()) return fail("search", "Açık emir formu kapatılamadı");
    if (!visibleNodes(CHART_TRIGGER)[0]) await openBotView(order, trace);
    if (!visibleNodes(CHART_TRIGGER)[0]) {
      const failure = await addChartModule(trace);
      if (failure) return fail("search", failure);
    }
    const trigger = visibleNodes(CHART_TRIGGER)[0];
    if (!trigger) return fail("search", "Atlas grafiği açılamadı");

    let instrumentId = null;
    if (pairLabel(trigger) !== pair) {
      trigger.click();
      const input = await waitFor(() => visibleNodes(SEARCH_INPUT)[0]);
      if (!input) return fail("search", "Atlas arama penceresi açılamadı");
      setNativeValue(input, order.symbol);
      // A listing shows its exchange ("ARCA • ..."); a coin shows only its name.
      const found = await waitFor(() => {
        const results = visibleNodes(SEARCH_RESULT).filter(result => {
          const lines = [...queryAll("p", result)].map(node => cellText(node));
          return lines[0] === pair && !(lines[1] || "").includes("•");
        });
        return results.length ? results : null;
      });
      if (found?.length !== 1) {
        pressEscape();
        return fail("search", found ? "Aramada birden fazla aynı çift çıktı" : `${pair} Atlas aramasında bulunamadı`);
      }
      instrumentId = found[0].getAttribute("data-gtm-instrument-id");
      found[0].click();
      if (!await waitFor(() => pairLabel(visibleNodes(CHART_TRIGGER)[0]) === pair)) return fail("search", `Grafik ${pair} çiftine geçmedi`);
      await waitFor(() => !visibleNodes(SEARCH_INPUT).length);
      await waitMs(400);
    }
    trace.push({ step: "search", ok: true, detail: pair });

    const open = await waitFor(() => {
      const buttons = visibleNodes(`[data-gtm-handle="${order.side === "sell" ? "chart-sell" : "chart-buy"}"]`)
        .filter(button => isCrypto(button) && (!instrumentId || button.getAttribute("data-gtm-instrument-id") === instrumentId));
      return buttons.length === 1 ? buttons[0] : null;
    });
    if (!open) return fail("open-form", "Grafikte bu coinin Al/Sat düğmesi tek olarak bulunamadı");
    instrumentId = open.getAttribute("data-gtm-instrument-id");
    open.click();
    if (!await waitFor(orderCard, 2000)) {
      open.click();
      if (!await waitFor(orderCard)) return fail("open-form", "Emir formu açılamadı");
    }
    const sideTab = visibleNodes(`[id$="-trigger-${order.side}"]`, orderCard())[0];
    if (!sideTab) return fail("side", order.side === "sell" ? "Sat kontrolü bulunamadı" : "Al kontrolü bulunamadı");
    sideTab.click();
    // The submit button names the instrument, side and order type the form would really send.
    const submit = () => visibleNodes(ORDER_SUBMIT).find(node => isCrypto(node)
      && node.getAttribute("data-gtm-instrument-id") === instrumentId
      && node.getAttribute("data-gtm-order-side") === order.side
      && node.getAttribute("data-gtm-order-type") === "market");
    if (!await waitFor(() => submit() && pairLabel(orderCard()) === pair)) return fail("side", `Form ${pair} için kolay ${order.side === "sell" ? "satış" : "alış"} göstermiyor`);
    trace.push({ step: "side", ok: true, detail: order.side === "sell" ? "Kolay sat" : "Kolay al" });

    // The plan is in dollars and the form in lira, so the coin's own two prices give the rate.
    const prices = await readPairPrices();
    const dollar = prices.USDT || prices.USD;
    if (!await waitFor(() => pairLabel(orderCard()) === pair && submit())) return fail("price", `Form ${pair} çiftine geri dönmedi`);
    if (!(dollar > 0) || !(prices.TL > 0) || !(order.expectedPrice > 0)) return fail("price", "Coinin TL ve dolar fiyatı birlikte okunamadı");
    const slip = Math.abs(dollar - order.expectedPrice) / order.expectedPrice * 100;
    if (slip > Number(order.maxSlippagePercent)) return fail("price", `Fiyat sapması limiti aşıldı · %${slip.toFixed(2)} > %${order.maxSlippagePercent}`);
    trace.push({ step: "price", ok: true, detail: `${dollar} dolar · ₺${prices.TL} · sapma %${slip.toFixed(2)}` });

    const modeOf = () => visibleNodes('[data-gtm-handle="multi-mode-input-step"]', orderCard())[0]?.getAttribute("data-gtm-mode-key");
    if (modeOf() !== "AMOUNT_BASED") {
      visibleModeToggle()?.click();
      if (!await waitFor(() => modeOf() === "AMOUNT_BASED")) return fail("amount-mode", "Tutar kipine geçilemedi");
    }
    const amountNode = visibleNodes(AMOUNT_INPUT, orderCard())[0];
    if (!amountNode) return fail("amount", "Tutar alanı bulunamadı");
    const amount = Math.floor(order.notionalUsd * prices.TL / dollar * 100) / 100;
    setNativeValue(amountNode, String(amount).replace(".", ","));
    // Leaving the field is when Atlas raises a small amount to its minimum, so read it only afterwards.
    amountNode.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await waitMs(500);
    const typed = parseTurkishNumber(amountNode.value);
    if (Math.abs(typed - amount) > 0.011) {
      setNativeValue(amountNode, "");
      return fail("amount", typed > amount ? `Tutar ₺${amount}, Atlas'ın en az tutarı ₺${typed}` : "Tutar alanı yazılan değeri tutmadı");
    }
    trace.push({ step: "amount", ok: true, detail: `₺${amount}` });
    const button = submit();
    if (!button) {
      setNativeValue(amountNode, "");
      return fail("submit", "Emir ver düğmesi bulunamadı");
    }
    // Dry-Run needs no money, so a switched-off button is reported but does not fail it.
    const ready = !button.disabled;
    trace.push({ step: "submit", ok: ready, detail: ready ? "Emir ver hazır" : "Emir ver kapalı · bakiye yetmiyor olabilir" });
    trace.push({ step: "dry-run", ok: true, detail: "Emir ver tıklanmadı" });
    const reason = `Dry-Run tamam · ${pair} ₺${amount} yazıldı, gönderilmedi${ready ? "" : " · Emir ver kapalı, bakiye yetmiyor olabilir"}`;
    return { status: "dry_run_ok", reason, neden: reason, trace, clickedSubmit: false };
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
    if (order.assetClass === "crypto") return fillCryptoOrder(order, trace, reject);
    const navigationFailure = await openOrderSymbol(order, trace);
    if (navigationFailure) {
      trace.push({ step: "search", ok: false, detail: navigationFailure });
      return reject(navigationFailure);
    }
    if (visibleNodes(ORDER_SUBMIT).some(isCrypto)) {
      trace.push({ step: "symbol", ok: false, detail: "Kripto formu" });
      return reject("Açık form bir coine ait · hisse emri durduruldu");
    }
    const symbolNode = querySelectorSafe(selectors.symbolSelector);
    const visibleSymbol = visibleOrderSymbol(symbolNode, order.symbol);
    if (!visibleSymbol) {
      trace.push({ step: "symbol", ok: false, detail: cellText(symbolNode).slice(0, 40) || "sembol yok" });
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
    await waitMs(100);
    trace.push({ step: "side", ok: true, detail: order.side === "sell" ? "Sat seçildi" : "Al seçildi" });
    const modeFailure = await ensureTutarMode(order, trace, reject);
    if (modeFailure?.status === "rejected") return modeFailure;
    const amountNode = await resolveAmountInput(selectors.amountInputSelector, order.side);
    if (!amountNode || !isVisible(amountNode)) {
      trace.push({ step: "amount", ok: false, detail: "Tutar alanı yok" });
      return reject("Tutar veya adet alanı bulunamadı");
    }
    // Atlas reads Turkish numbers: a dot groups thousands, so "99.61" would become 9961.
    setNativeValue(amountNode, String(order.notionalUsd).replace(".", ","));
    // A refused order must not leave an amount behind that a click could still send.
    const rejectFilled = message => {
      setNativeValue(amountNode, "");
      return reject(message);
    };
    const readBack = String(amountNode.value || "");
    const numeric = Number(readBack.replace(/[^\d,]/g, "").replace(",", "."));
    if (!(numeric > 0) || Math.abs(numeric - order.notionalUsd) > 0.011) {
      trace.push({ step: "amount", ok: false, detail: readBack });
      return rejectFilled("Tutar alanı yazılan değeri tutmadı");
    }
    trace.push({ step: "amount", ok: true, detail: readBack });
    const priceNode = resolvePriceNode(selectors.priceSelector);
    const visiblePrice = parsePrice(readNodePrice(priceNode));
    if (!(order.expectedPrice > 0) || !(visiblePrice > 0)) {
      trace.push({ step: "price", ok: false, detail: "Fiyat okunamadı" });
      return rejectFilled("Görünen fiyat veya beklenen fiyat okunamadı");
    }
    const slip = Math.abs(visiblePrice - order.expectedPrice) / order.expectedPrice * 100;
    if (slip > Number(order.maxSlippagePercent)) {
      trace.push({ step: "price", ok: false, detail: `Sapma %${slip.toFixed(2)}` });
      return rejectFilled(`Fiyat sapması limiti aşıldı · %${slip.toFixed(2)} > %${order.maxSlippagePercent}`);
    }
    trace.push({ step: "price", ok: true, detail: `$${visiblePrice}` });
    const submitNode = (() => {
      try {
        const nodes = [...document.querySelectorAll(selectors.submitButtonSelector || "")];
        return nodes.find(node => isVisible(node)) || nodes[0] || null;
      } catch {
        return querySelectorSafe(selectors.submitButtonSelector);
      }
    })();
    if (!submitNode || !isVisible(submitNode)) {
      trace.push({ step: "submit", ok: false, detail: "Gönder düğmesi yok" });
      return rejectFilled("Emri Gönder düğmesi bulunamadı");
    }
    if (submitNode.disabled || submitNode.getAttribute("aria-disabled") === "true") {
      trace.push({ step: "submit", ok: false, detail: "Gönder düğmesi kapalı" });
      return rejectFilled("Emri Gönder düğmesi etkin değil");
    }
    trace.push({ step: "submit", ok: true, detail: "Gönder düğmesi hazır" });
    if (order.mode === "browser_dry_run") {
      trace.push({ step: "dry-run", ok: true, detail: "Gönder ve Onayla tıklanmadı" });
      return { status: "dry_run_ok", reason: "Dry-Run tamam · gönder tuşuna basılmadı", neden: "Dry-Run tamam · gönder tuşuna basılmadı", trace, clickedSubmit: false };
    }
    if (order.mode !== "browser_live") return reject("Tarayıcı emir kipi geçersiz");
    const before = new Set(visibleNodes(DIALOG_SELECTOR));
    const limitPrice = visibleLimitPrice();
    submitNode.click();
    trace.push({ step: "live-submit", ok: true, detail: "Emri Gönder tıklandı" });
    let clickedConfirm = false;
    try {
      clickedConfirm = await confirmIfAsked(selectors, before, trace);
    } catch {
      // The submit click already happened, so this can never be reported as rejected.
      trace.push({ step: "confirm", ok: false, detail: "Onay penceresi okunamadı" });
    }
    try {
      await closeSubmittedCard(amountNode, trace);
    } catch {
      // Closing is cosmetic; the order result must still be reported.
    }
    const reason = "Emir gönderildi · gerçekleşmeyi Atlas bildirimlerinden kontrol edip işaretleyin";
    return { status: "submitted", reason, neden: reason, trace, clickedSubmit: true, clickedConfirm, limitPrice };
  }

  function sendSnapshot({ force = false, manual = false } = {}) {
    if (!active) return;
    if (!force && document.hidden) return;
    const now = Date.now();
    if (!manual && lastSnapshotAt && now - lastSnapshotAt < CAPTURE_MIN_GAP_MS) return;
    lastSnapshotAt = now;
    beginSnapshotPass();
    const quotes = extractVisibleQuoteTable();
    const positions = snapshotBudgetExceeded() ? null : extractVisibleTable();
    const chartSent = sendVisibleCharts({ force });
    if (!positions && !quotes && !chartSent) {
      sendRuntimeMessage({ type: "atlas:bridge-status", status: "no-table" });
      return;
    }
    if (positions?.rows?.length) sendTable(positions, "atlas.visible-table.v1", { force });
    if (quotes?.rows?.length) sendTable(quotes, "atlas.visible-quotes.v1", { force });
  }

  function scheduleIdleSnapshot(options = {}) {
    if (!active) return;
    pendingSnapshot = {
      force: Boolean(pendingSnapshot?.force || options.force),
      manual: Boolean(pendingSnapshot?.manual || options.manual)
    };
    if (idleHandle != null) return;
    const run = () => {
      idleHandle = null;
      const next = pendingSnapshot || {};
      pendingSnapshot = null;
      sendSnapshot(next);
    };
    if (typeof requestIdleCallback === "function") {
      idleHandleIsTimeout = false;
      idleHandle = requestIdleCallback(run, { timeout: 1500 });
    } else {
      idleHandleIsTimeout = true;
      idleHandle = setTimeout(run, 0);
    }
  }

  try {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type === "atlas:begin-capture") {
      active = true;
      lastPayloadByType.clear();
      lastCapturedAtByType.clear();
      scheduleIdleSnapshot({ force: true });
    }
    if (message?.type === "atlas:request-snapshot") {
      if (!active) active = true;
      scheduleIdleSnapshot({ force: true, manual: message.manual === true });
    }
    if (message?.type === "atlas:probe-order-panel") {
      try {
        const report = probeOrderPanel();
        if (typeof sendResponse === "function") sendResponse({ ok: true, report });
        else sendRuntimeMessage({ type: "atlas:order-panel-probe", payload: report });
      } catch (error) {
        if (typeof sendResponse === "function") sendResponse({ ok: false, error: String(error?.message || "Al/Sat paneli taranamadı") });
      }
      return true;
    }
    if (message?.type === "atlas:execute-order") {
      executeBrowserOrder(message.order, message.schema).finally(() => {
        // A Dry-Run stays on the bot view so the filled form can be checked.
        if (message.order?.mode === "browser_live") viewTab(message.order.returnViewId)?.click();
      }).then(result => {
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
    if (message?.type === "atlas:has-order-form") {
      // The chart can search for any symbol; a bare order form only serves the symbol it shows.
      sendResponse({ ready: visibleNodes(ORDER_SUBMIT).length > 0 || visibleNodes(CHART_TRIGGER).length > 0 });
      return;
    }
    if (message?.type === "atlas:check-fill") {
      readFillNotifications(message.order?.symbol).then(texts => {
        if (texts.length) sendRuntimeMessage({ type: "atlas:fill-notifications", clientOrderId: message.order?.clientOrderId, texts });
      }).catch(() => {});
      return;
    }
    if (message?.type === "atlas:end-capture") {
      active = false;
      if (timer) clearTimeout(timer);
      timer = undefined;
      cancelIdleSnapshot();
      sendRuntimeMessage({ type: "atlas:bridge-status", status: "stopped" });
    }
  });
  } catch (err) {
    teardownInvalidated();
  }
})();
