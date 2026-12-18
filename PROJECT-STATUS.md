# Project status — 2026-12-18

## Implemented in v0.1.1

- Local dark-mode dashboard with a synthetic demo view, editable local watchlist, snapshot status, and position table.
- Watchlist entries now store symbol, instrument type, and market. Existing string-only watchlists are migrated locally.
- Watchlist validation and duplicate handling are tested. The UI identifies whether a symbol appears in the last captured portfolio snapshot.
- The dashboard explicitly says watchlist quotes are not connected. Adding a symbol does not start a quote subscription or submit an order.
- Chrome Manifest V3 extension source, with user-triggered capture on an Atlas tab.
- Semantic table/ARIA grid reader and a custom rendered-grid adapter designed from the current Atlas positions layout.
- Native Messaging host, bounded JSON framing, per-user installer for macOS/Linux, schema validation, and restrictive local snapshot file permissions.
- Optional Python MCP server with two read-only tools.
- Parsers, paper-order risk checks, source documentation, and GitHub Actions test workflow.

## Verification completed

- `npm run verify`: 24 tests passed, 0 failed.
- Node syntax checks: passed for the extension, core, and host.
- Python syntax compilation: passed for the MCP adapter.
- Extension manifest JSON validation: passed.
- Native Messaging handshake: passed with a synthetic Chrome extension origin.
- Local server smoke test: passed with a synthetic snapshot.
- Static security checks: passed. This does not constitute an independent security audit.
- Public source repository created under `alpergultekin` at https://github.com/alpergultekin/atlas-trading-mcp.

## Still pending

- Load the unpacked extension into the user's Chrome and register the native host on the user's Mac.
- A read-only shape check on the current Atlas positions view matched the expected columns and row alignment without returning account values. The extension has not been installed, so its live capture is not yet end-to-end tested.
- Implement an Atlas-visible quote module reader for user-added watchlist symbols and verify quote update cadence and source timestamps. The current bridge reads only the positions table.
- Confirm Midas terms and permitted programmatic use for external display or automation.
- Obtain an exchange/source timestamp. `capturedAt` currently means the time the browser DOM was read, not the time the market data was generated.
- Run the optional MCP adapter with the official Python SDK. The SDK is not installed in this workspace.
- Build a signed desktop installer. The current dashboard is a local web app, not a `.dmg` or `.exe`.
- Implement LLM provider adapters, full paper-trading automation, and any authorized real-order adapter.
