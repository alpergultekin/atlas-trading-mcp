# Changelog

## 0.1.1 — 2026-12-18

- Added typed user watchlists for US and BIST stocks, ETFs, and other symbols.
- Migrated the prior symbol-only local watchlist format.
- Added validation, market-aware duplicate checks, and a 250-entry safety bound.
- Clarified that saved watchlist entries do not receive quotes in this prototype.
- Added local DOM-read age reporting and warnings for unknown or mixed currencies.
- Added a Turkish setup and troubleshooting guide.
- Adjusted the rendered-grid adapter for the current Atlas body wrapper, based on a read-only page-structure check.

## 0.1.0 — 2026-12-18

- Created the initial local-first project structure.
- Added an opt-in Chrome Atlas bridge prototype using visible semantic tables and Native Messaging.
- Added a loopback dashboard, strict snapshot parser, risk-rule helpers, and optional read-only MCP adapter.
- Added synthetic demo mode and automated tests.
- No live broker order tools are included.
