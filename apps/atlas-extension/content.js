(() => {
  if (location.origin !== "https://atlas.getmidas.com") return;
  if (globalThis.__atlasTradingBridgeInstalled) return;
  globalThis.__atlasTradingBridgeInstalled = true;

  let observer;
  let timer;
  let active = false;
  let lastPayload = "";
  let lastCapturedAt = 0;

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

  function sendSnapshot() {
    if (!active) return;
    const table = extractVisibleTable();
    if (!table || !table.rows.length) {
      chrome.runtime.sendMessage({ type: "atlas:bridge-status", status: "no-table" }).catch(() => {});
      return;
    }
    const fingerprint = JSON.stringify(table);
    const now = Date.now();
    if (fingerprint === lastPayload && now - lastCapturedAt < 15000) return;
    lastPayload = fingerprint;
    lastCapturedAt = now;
    const payload = {
      schema: "atlas.visible-table.v1",
      pageOrigin: location.origin,
      capturedAt: new Date(now).toISOString(),
      headers: table.headers,
      rows: table.rows
    };
    chrome.runtime.sendMessage({ type: "atlas:visible-snapshot", payload }).catch(() => {});
  }

  function scheduleCapture() {
    if (!active || timer) return;
    timer = setTimeout(() => { timer = null; sendSnapshot(); }, 900);
  }

  chrome.runtime.onMessage.addListener(message => {
    if (message?.type === "atlas:begin-capture") {
      active = true;
      if (observer) observer.disconnect();
      observer = new MutationObserver(scheduleCapture);
      observer.observe(document.body, { childList: true, subtree: true, characterData: true });
      sendSnapshot();
    }
    if (message?.type === "atlas:end-capture") {
      active = false;
      if (observer) observer.disconnect();
      observer = undefined;
      if (timer) clearTimeout(timer);
      timer = undefined;
      chrome.runtime.sendMessage({ type: "atlas:bridge-status", status: "stopped" }).catch(() => {});
    }
  });
})();
