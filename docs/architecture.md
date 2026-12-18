# Architecture

```text
Midas Atlas tab
      │ user clicks Connect
      ▼
Chrome extension popup + service worker
      │ rendered positions-grid snapshot
      ▼ Native Messaging (stdio, browser-managed)
Local native host
      │ validated JSON, user-only file permissions
      ├──────────────► local dashboard on 127.0.0.1
      └──────────────► optional stdio MCP server
```

## Components

- **Extension:** Has `activeTab`, `scripting`, `nativeMessaging`, and `storage` permissions. It has no broad host permission and is only injected after the user opens the popup on the Atlas domain.
- **Content reader:** Finds semantic tables/ARIA grids first, then supports Atlas's rendered virtualized positions grid. It captures a compact header/row payload. It does not examine hidden state or network traffic.
- **Native host:** Verifies the Chrome extension origin format and payload schema. It atomically writes the latest normalized snapshot to the OS user data directory.
- **Dashboard:** A dependency-free local page served by Node on `127.0.0.1`. It reads the latest snapshot. Demo data is client-side synthetic data. Editable watchlist entries are stored in that browser's local storage and never become orders.
- **MCP adapter:** Optional Python SDK server, launched by a local MCP client over stdio. It exposes only status and snapshot tools.

## Atlas is the primary source

This prototype does not fall back to a market-data provider. The bridge currently reads a visible positions table only. It does not provide quotes for symbols that are merely in the watchlist. The official Atlas product page describes live market data for people using Atlas, but that does not establish a third-party API, external redistribution rights, or the freshness of a value read from the page. See [Atlas](https://www.getmidas.com/atlas/).

`capturedAt` is the local time when the extension read the visible DOM. It is not an exchange timestamp. If Atlas is disconnected or the last capture ages past the local threshold, the UI reports stale/disconnected state. A secondary provider must never be selected silently.

## Execution boundary

There are no broker order tools in this release. Strategy, paper-trading, and live-execution components must be separate. A future broker adapter must use a documented, authorized API and pass explicit user controls and independent risk checks. An LLM must never be able to change risk limits or bypass the execution gate.
