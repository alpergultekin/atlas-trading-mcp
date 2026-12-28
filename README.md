# Atlas Trading MCP

Local-first project for reading user-visible portfolio and watchlist data from Midas Atlas, researching markets with configurable LLM providers, and testing strategies in paper trading.

**Status: early prototype.** The opt-in Chrome bridge reads rendered Atlas positions and supported visible watchlist quote rows, then forwards separate validated snapshots to a local native host. It does not inspect hidden application state, browser storage, or network traffic. Live portfolio and a visible watchlist quote have reached the local API. Quote source market timestamps remain unavailable. Version 0.2.7 displays every row in the received snapshot and provides a local rules-based council preview plus a paper-only SOXL wait plan. Paper trading is simulated. A Real Trading option is visible but locked because this project has no authorized broker execution adapter.

Public source repository: [github.com/alpergultekin/atlas-trading-mcp](https://github.com/alpergultekin/atlas-trading-mcp).

## Principles

- Atlas is the primary data source. The bridge does not silently substitute another quote provider.
- Capture starts only after the user clicks Connect in the extension popup.
- The extension reads rendered positions-grid cells and visible watchlist quote rows. Its positions adapter supports Atlas's rendered scrollable grid. It does not inspect network traffic, page storage, cookies, credentials, hidden application state, or buy/sell controls.
- Extension-to-app communication uses Chrome Native Messaging. No public server is required.
- The local dashboard binds to `127.0.0.1` only.
- The app watchlist accepts user-added US and BIST symbols, with an instrument type. Its entries stay in that browser's local storage and are not added to Atlas. Quotes are read only if already visible in Atlas's own watchlist module.
- The dashboard offers Analysis, Paper Trading, Assisted, and Autonomous Live modes. Live can be selected for visibility, but order entry stays unavailable until a separately reviewed, documented broker adapter exists.
- Paper Trading starts with a configurable $100 virtual account. Capital, maximum order value, daily loss percentage, and per-position stop threshold are adjustable in the dashboard and stored in browser-local storage. Paper orders require a fresh visible USD quote, and Assisted mode requires a separate confirmation.
- Paper stop thresholds are simulated using visible quotes. Gaps, delayed data, or unavailable quotes may cause simulated results to differ from actual execution. The paper ledger never sends broker orders.
- The AI Council section currently contains four local rule-based checks. It does not call an AI model or send portfolio data to an external provider.
- The SOXL wait plan can be applied to Paper Trading. It remains in a no-entry state unless fresh SOXL quotes and usable trend history become available. Applying it sends no order.
- `capturedAt` means when the browser read the displayed table. It does not give the source-market timestamp. The local reader checks the DOM every 15 seconds while the user-started bridge is active. That does not establish Atlas's quote update cadence.
- The dashboard does not add across currencies or compare positions in a chart when their currency is mixed or unknown.
- Research analysis can send market data to configured LLM providers (Gemini, OpenRouter, Groq, Cloudflare, and an optional local model). Real-order execution is not connected. MCP outputs can be sent to a model provider by the MCP client, so inspect provider privacy settings before enabling integrations.
- Paper trading and live execution must remain separate. Any future live execution requires an authorized, documented broker interface and a separately enabled execution adapter.

## Crypto (paper only)

The **Kripto** tab runs a separate virtual-money bot on 13 to 55 coins with Yahoo Finance prices. Two of its five modes watch 5-minute prices. It has its own ledger and sends no orders. See [research and limits (Turkish)](docs/crypto-research.tr.md).

## Repository layout

```text
apps/
  atlas-extension/   User-initiated Manifest V3 bridge
  core/              Local dashboard server
  dashboard/         Dependency-free dashboard UI
  mcp-server/        Optional Python MCP adapter
  native-host/       Validates and stores local bridge snapshots
packages/core/       Snapshot parser, storage paths, risk rules
tests/               Node built-in test suite
docs/                Architecture, setup, and data limitations
```

## Requirements

- Node.js 20 or later
- Google Chrome for the unpacked extension prototype
- Python 3.11+ and the official MCP Python SDK only if running the optional MCP adapter

## Run the local dashboard

```sh
npm run dev
```

Open `http://127.0.0.1:4173`. The dashboard starts disconnected. Use **Demo veriyi göster** to see clearly labeled synthetic data. Demo data never enters the Atlas snapshot store.

Run checks with:

```sh
npm run verify
```

## Connect the development extension on macOS or Linux

For a user-focused setup and troubleshooting checklist, see [`docs/kurulum-ve-kullanim.tr.md`](docs/kurulum-ve-kullanim.tr.md).

1. Open `chrome://extensions`, enable Developer mode, and choose **Load unpacked**.
2. Select `apps/atlas-extension` and copy its extension ID.
3. From this repository, run `npm run install:native-host -- --extension-id YOUR_32_CHARACTER_EXTENSION_ID`.
4. Restart Chrome. Open Midas Atlas, then click the extension and choose **Connect to this Atlas tab**.
5. The extension must find a supported rendered positions grid, a visible watchlist quote table, or Atlas's supported accessible quote-row layout. If it cannot find either, it reports that no supported visible data was found.
6. Stop capture from the extension popup when finished.

The installer writes a user-level Native Messaging manifest for this extension ID. It does not collect a Midas password. Review the script before running it. Windows packaging and signing are not implemented yet.

## Optional MCP server

The MCP adapter exposes read-only tools for connection status, portfolio positions, and visible watchlist quotes. Install the official SDK in a virtual environment, then run the adapter using stdio. The MCP client may send returned financial data to its configured LLM provider.

```sh
python -m venv .venv
. .venv/bin/activate
python -m pip install -r apps/mcp-server/requirements.txt
python apps/mcp-server/server.py
```

## Limitations

- Atlas's rendered layout can change. The positions adapter supports the currently inspected virtualized grid. Quote capture supports semantic tables, ARIA grids, and the accessible price-row pattern observed inside Atlas's visible watchlist module. The adapter matches separate symbol and price columns by visible row alignment. Live quote delivery remains under validation.
- The unpacked prototype has been loaded in Chrome and live portfolio capture has been verified locally. The observed Atlas price label is `Son fiyat`; source timestamp and update cadence remain unknown. This does not confirm continuous quote streaming, historical candles, or programmatic data rights.
- The official [Atlas product page](https://www.getmidas.com/atlas/) describes live market data for Atlas users. This prototype does not have a documented third-party quote API or verified permission for external display, and it cannot confirm the timestamp behind a visible value.
- Data freshness is measured from the last successful visible-table capture. It is not proof that Atlas itself is receiving exchange-real-time data.
- Optional LLM API keys can be configured for research. No trade tools or broker order APIs are implemented.
- This software is unaudited and is not investment advice.

## License

MIT. This is an independent community project and is not affiliated with or endorsed by Midas.
