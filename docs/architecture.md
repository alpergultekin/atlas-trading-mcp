# Architecture

```text
Midas Atlas tab
      │ user clicks Connect
      ▼
Chrome extension popup + service worker
      │ rendered positions / watchlist rows
      ▼ Native Messaging (stdio, browser-managed)
Local native host
      │ validated JSON, user-only file permissions
      ├──────────────► local dashboard on 127.0.0.1
      └──────────────► optional stdio MCP server
```

## Components

- **Extension:** Has `activeTab`, `scripting`, `nativeMessaging`, and `storage` permissions. It has no broad host permission and is only injected after the user opens the popup on the Atlas domain.
- **Content reader:** Finds semantic tables/ARIA grids for portfolio and watchlist quotes, supports Atlas's rendered virtualized positions grid, and recognizes the observed accessible quote-row pattern inside the watchlist module. Quote and position payloads use separate schemas. It does not examine hidden state or network traffic.
- **Native host:** Verifies the Chrome extension origin format and payload schema. It atomically writes separate portfolio and quote snapshots to the OS user data directory.
- **Dashboard:** A dependency-free local page served by Node on `127.0.0.1`. It reads the latest portfolio and quote snapshots. Demo data is client-side synthetic data. Editable watchlist entries are stored in that browser's local storage and never become orders.
- **MCP adapter:** Optional Python SDK server, launched by a local MCP client over stdio. It exposes status, portfolio, and visible-watchlist quote tools.

## Atlas is the primary source

Paper scanning prefers fresh Midas Atlas watchlist quotes when the extension is connected and the snapshot is at most 30 seconds old. The bridge can read quote rows only when they are already rendered in Atlas's visible watchlist module. It does not add symbols to Atlas. The official Atlas product page describes live market data for people using Atlas, but that does not establish a third-party API, external redistribution rights, or the freshness of a value read from the page. See [Atlas](https://www.getmidas.com/atlas/).

If Atlas quotes are disconnected or stale, paper scanning falls back to Yahoo Finance extended-hours 5-minute bars for a liquid standalone US universe. The dashboard shows the active source (`Atlas Canlı` or `Yahoo 24/5`). Frozen or missing prices still block new entries. Bot scanning never reads the real Atlas portfolio snapshot.

`capturedAt` is the local time when the extension read the visible DOM. It is not an exchange timestamp. If Atlas is disconnected or the last capture ages past the local threshold, the UI reports stale/disconnected state. Yahoo fallback is labeled in Karar Akışı rather than selected silently.

## Execution boundary

There are no broker order tools in this release. Strategy, paper-trading, and live-execution components must be separate. Paper remains the default. Browser Dry-Run and opt-in Browser Live use a local idempotent queue, DOM calibration, and fail-closed guardrails. A future broker adapter must use a documented, authorized API and pass explicit user controls and independent risk checks. An LLM must never be able to change risk limits or bypass the execution gate. MCP stays read-only.

Paper backtest uses the same `runSignalPipeline` → `runRiskGate` → `PaperExecutor` path as the live paper loop, on an isolated ledger. `GET /api/bot/backtest` is localhost-only and educational. MCP remains read-only.
