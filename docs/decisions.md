# Product and architecture decisions

| Decision | Current choice | Reason / status |
|---|---|---|
| Product identity | Atlas Trading MCP | Independent open-source trading workspace |
| Project owner | `alpergultekin` | User-provided GitHub account |
| Main data source | Midas Atlas | User's requested primary account and market-data connection |
| Atlas bridge | User-started Chrome extension plus local Native Messaging host | Keeps credentials out of the app and avoids a public bridge server |
| Data access boundary | Rendered positions and watchlist quote rows | No hidden state, cookies, storage, network interception, or order controls |
| LLM support | GPT, Claude, Gemini, Grok, and local models are planned | Provider adapters remain optional and unimplemented |
| Watchlists | User-editable stocks and ETFs | Initial symbols are examples, not a fixed universe |
| Watchlist market data | Read only rows already visible in Atlas | A locally saved symbol alone is not added to Atlas and does not create a quote feed |
| Capture timestamp | Local DOM read time | Must not be presented as an exchange timestamp |
| Mixed-currency totals | Suppressed when currency is mixed or unknown | Avoids adding TRY and USD without a verified conversion rate |
| Live trading | Dashboard exposes a locked fourth mode | No broker API is available. Selecting it never enables order entry |
| Paper trading | Browser-local ledger with configurable user risk limits | Simulated only. Initial virtual budget is $100, with no hard-coded maximum budget |
| Public source | `https://github.com/alpergultekin/atlas-trading-mcp` | Initial public prototype published under the requested account |
| Current implementation | v0.2.7 local quote and portfolio bridge, full received-snapshot table, local council preview, SOXL paper wait plan, four-mode dashboard, configurable paper controls, and read-only MCP tools | The portfolio display shows every row in the latest captured snapshot. SOXL strategy stays no-entry without fresh quotes and trend history. Live execution remains locked |
