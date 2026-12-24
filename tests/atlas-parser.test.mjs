import test from "node:test";
import assert from "node:assert/strict";
import { parseAtlasReturnCell, parseAtlasVisibleTable, parseLocaleNumber } from "../packages/core/atlas-parser.mjs";

const fixture = {
  schema: "atlas.visible-table.v1",
  pageOrigin: "https://atlas.getmidas.com",
  capturedAt: "2026-12-18T13:00:00.000Z",
  headers: ["Varlık", "Adet", "Fiyat", "Ort. Maliyet", "Pozisyon", "Dağılım", "Günlük getiri", "Toplam getiri"],
  rows: [["SOXL", "2,002953928", "$43.11", "$532.84", "$677.74", "%5,14", "-$22.81(-%3.26)", "-$389.52(-%36.50)"]]
};

test("parses decimal and grouped currency formats", () => {
  assert.equal(parseLocaleNumber("2,002953928"), 2.002953928);
  assert.equal(parseLocaleNumber("$13.193,29"), 13193.29);
  assert.equal(parseLocaleNumber("-$22.81(-%3.26)"), -22.81);
  assert.equal(parseLocaleNumber("%5,14"), 5.14);
});

test("normalizes a valid visible Atlas position table", () => {
  const result = parseAtlasVisibleTable(fixture);
  assert.equal(result.source, "midas-atlas-visible-table");
  assert.equal(result.positions[0].symbol, "SOXL");
  assert.equal(result.positions[0].quantity, 2.002953928);
  assert.equal(result.positions[0].positionValue, 677.74);
  assert.equal(result.positions[0].dailyReturn, -22.81);
  assert.equal(result.positions[0].dailyPnl, -22.81);
  assert.equal(result.positions[0].dailyReturnUnit, "usd");
  assert.equal(result.positions[0].dailyReturnPct, -3.26);
  assert.equal(result.positions[0].currency, "USD");
  assert.equal(result.listedPositionCurrency, "USD");
});

test("treats Midas daily return dollars separately from percent", () => {
  const cell = parseAtlasReturnCell("+$30.75(+%1.34)");
  assert.equal(cell.unit, "usd");
  assert.equal(cell.amount, 30.75);
  assert.equal(cell.percent, 1.34);
  const result = parseAtlasVisibleTable({
    ...fixture,
    rows: [["ANT", "15.2", "$152.92", "$97.10", "$2324.40", "%8,10", "+$30.75(+%1.34)", "+$848.55(+%57.50)"]]
  });
  assert.equal(result.positions[0].dailyPnl, 30.75);
  assert.equal(result.positions[0].dailyReturn, 30.75);
  assert.equal(result.positions[0].dailyReturnPct, 1.34);
  assert.notEqual(result.positions[0].dailyReturnPct, 30.75);
});

test("does not combine portfolio amounts across currencies", () => {
  const result = parseAtlasVisibleTable({ ...fixture, rows: [
    fixture.rows[0],
    ["THYAO", "5", "₺10,00", "₺8,00", "₺50,00", "%1", "₺2,00", "₺10,00"]
  ] });
  assert.equal(result.positions[1].currency, "TRY");
  assert.equal(result.listedPositionValue, null);
  assert.deepEqual(result.listedPositionValueByCurrency, { USD: 677.74, TRY: 50 });
});

test("rejects a non-Atlas origin", () => {
  assert.throws(() => parseAtlasVisibleTable({ ...fixture, pageOrigin: "https://example.com" }), /origin/);
});

test("fails closed if required visible columns are absent", () => {
  assert.throws(() => parseAtlasVisibleTable({ ...fixture, headers: ["Varlık", "Fiyat"], rows: [["SOXL", "$43.11"]] }), /Missing required/);
});

test("ignores malformed symbols and duplicate rows", () => {
  const result = parseAtlasVisibleTable({ ...fixture, rows: [...fixture.rows, ["SOXL", "1", "$43.11", "$1", "$43.11", "%1", "$1", "$1"], ["bad ticker!", "1", "$43.11", "$1", "$43.11", "%1", "$1", "$1"]] });
  assert.equal(result.positions.length, 1);
});
