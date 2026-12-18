# Project status — 2026-12-18

## Implemented in v0.2.0

- Local dark-mode dashboard with a synthetic demo view, editable local watchlist, snapshot status, and position table.
- Watchlist entries now store symbol, instrument type, and market. Existing string-only watchlists are migrated locally.
- Watchlist validation and duplicate handling are tested. The UI identifies whether a symbol appears in the last captured portfolio snapshot.
- A user-visible Atlas watchlist quote parser now accepts only symbol and price columns, with optional market, currency, and change fields. Portfolio columns are rejected.
- Atlas portfolio and quote snapshots are validated and saved into separate user-only files. Quotes are exposed on a separate loopback API route and MCP tool.
- The dashboard can display Atlas-visible quote rows with local capture age and stale-state labeling. Local app watchlist entries remain separate from Atlas's own list.
- Chrome Manifest V3 extension source, with user-triggered capture on an Atlas tab.
- Semantic table/ARIA grid reader, a custom rendered-grid adapter for the current Atlas positions layout, and an accessible-row reader for the observed watchlist quote layout.
- Native Messaging host, bounded JSON framing, per-user installer for macOS/Linux, schema validation, and restrictive local snapshot file permissions.
- Optional Python MCP server with read-only connection, portfolio, and watchlist quote tools.
- Portfolio and quote parsers, paper-order risk checks, source documentation, and GitHub Actions test workflow.

## Verification completed

- `npm run verify`: 37 tests passed, 0 failed.
- Node syntax checks: passed for the extension, core, and host.
- Python syntax compilation: passed for the MCP adapter.
- Extension manifest JSON validation: passed.
- Native Messaging handshake: passed with a synthetic Chrome extension origin.
- Local server smoke test: passed with a synthetic snapshot.
- Static security checks: passed. This does not constitute an independent security audit.
- Public source repository created under `alpergultekin` at https://github.com/alpergultekin/atlas-trading-mcp.
- Synthetic quote parser, separate native-host storage, and local API integration tests pass.
- Synthetic content-script test confirms the accessible-row quote adapter only captures rows inside the watchlist module.
- MCP stdio smoke test passed with the installed official SDK 1.29 compatibility path. The declared SDK 2.x runtime path still needs a 2.x environment test.

## Still pending

- Load the unpacked extension into the user's Chrome and register the native host on the user's Mac.
- The extension is not installed and has not captured live Atlas quotes. The visible watchlist row structure and `Son fiyat` label were inspected, but first-cell symbol extraction and extension-to-host capture remain unverified end-to-end.
- No instrument was added to the user's Atlas list. The available market/exchange field and refresh cadence remain unknown.
- The bridge checks the visible DOM every 10 seconds while active. This is a local read interval, not an Atlas or exchange quote update guarantee.
- Confirm Midas terms and permitted programmatic use for external display or automation.
- Obtain an exchange/source timestamp. `capturedAt` currently means the time the browser DOM was read, not the time the market data was generated.
- Run the optional MCP adapter with the declared official SDK 2.x version and verify registration using MCP Inspector or a 2.x client.
- Build a signed desktop installer. The current dashboard is a local web app, not a `.dmg` or `.exe`.
- Implement LLM provider adapters, full paper-trading automation, and any authorized real-order adapter.
