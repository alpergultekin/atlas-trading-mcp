# Roadmap

## 0.1 — Atlas connection proof of concept

- [x] Local-first architecture and security boundaries
- [x] User-initiated Chrome extension source
- [x] Native Messaging host and user-level installer for macOS/Linux
- [x] Dashboard and synthetic demo data
- [x] Snapshot parser and risk-rule tests
- [x] Inspect current Atlas positions grid structure and design a rendered-grid adapter
- [x] Confirm the Atlas dashboard exposes a built-in watchlist module with visible instrument search
- [ ] Install in Chrome and test against live Atlas DOM
- [ ] Measure observed update cadence and stale-data behavior
- [ ] Confirm Midas terms and data-use permissions

## 0.2 — Data quality and watchlists

- [x] Add user-editable watchlists, market/type fields, validation, and legacy migration
- [ ] Verify visible quote columns, source timestamp, and update cadence in Atlas
- [x] Add fail-closed parsing and separate storage/API/MCP exposure for visible Atlas watchlist quotes
- [ ] Validate quote-table selectors and header aliases against a populated Atlas watchlist module
- [ ] Connect the local app watchlist to already-visible Atlas symbols without adding securities to the user's Atlas list
- [x] Show local DOM capture age and stale-data warnings
- [ ] Obtain an upstream source or exchange timestamp
- [ ] Test Atlas positions and quote screens across UI changes
- Add CSV import for historical analysis, with clear source labeling

## 0.3 — Research and paper trading

- Add technical indicators only when sufficient source candles are available
- Add reproducible backtests and synthetic market fixtures
- Add paper-trading strategy runner with independent risk limits

## 0.4 — LLM providers

- Add opt-in provider adapters for OpenAI, Anthropic, Google, xAI, and local models
- Show exactly which fields are sent to each provider
- Keep secrets in the OS credential store and never in source files

## 1.0 — Public release

- [x] Publish the early prototype source under the requested GitHub account
- Independent security review
- Confirm lawful and technically supported broker access
- macOS and Windows packaging/signing
- Prepare a stable product release after the review and connection work

Real-money order execution remains a separate future decision and requires a documented, authorized broker API, appropriate safeguards, and independent testing.
