# Changelog

## 0.2.0 — 2026-12-18

- Added a separate, fail-closed parser for user-visible Atlas watchlist quote tables.
- Added a scoped reader for Atlas's observed accessible watchlist price rows.
- Added isolated local quote storage, a loopback API endpoint, dashboard display, and an MCP read-only quotes tool.
- Added a 10-second local DOM capture check while the user-started bridge is active. This does not establish the source market-data update cadence.
- Kept portfolio and quote schemas and files separate. No quote source timestamp is claimed.
- Added synthetic parser, content-script row adapter, native-host storage, local API, and watchlist-match tests. Live Atlas capture still requires end-to-end validation.

## 0.1.1 — 2026-12-18

- Added typed user watchlists for US and BIST stocks, ETFs, and other symbols.
- Migrated the prior symbol-only local watchlist format.
- Added validation, market-aware duplicate checks, and a 250-entry safety bound.
- Clarified that locally saved app watchlist entries are not automatically added to Atlas.
- Added local DOM-read age reporting and warnings for unknown or mixed currencies.
- Added a Turkish setup and troubleshooting guide.
- Adjusted the rendered-grid adapter for the current Atlas body wrapper, based on a read-only page-structure check.

## 0.1.0 — 2026-12-18

- Created the initial local-first project structure.
- Added an opt-in Chrome Atlas bridge prototype using visible semantic tables and Native Messaging.
- Added a loopback dashboard, strict snapshot parser, risk-rule helpers, and optional read-only MCP adapter.
- Added synthetic demo mode and automated tests.
- No live broker order tools are included.
