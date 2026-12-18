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
| Live trading | Future optional mode, disabled by default | Requires documented broker authorization and independent safeguards |
| Paper trading | Separate from live execution | Supports safe strategy tests |
| Public source | `https://github.com/alpergultekin/atlas-trading-mcp` | Initial public prototype published under the requested account |
| Current implementation | v0.2.0 local quote and portfolio bridge, dashboard, and read-only MCP tools | Live extension capture remains uninstalled and not yet end-to-end tested |
