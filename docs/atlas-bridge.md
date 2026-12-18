# Atlas bridge prototype

## Supported capture shape

The extension searches the current Atlas page for visible `<table>` elements or `[role=grid]` / `[role=table]` elements. For watchlist quotes, it also supports the accessible row pattern observed in the visible Atlas watchlist module. That pattern uses rendered, role-less rows and an accessible `Son fiyat` label. The quote reader is scoped to that module, requires a symbol at the start of the first visible cell, and only forwards symbol and price. If the expected structure is absent or ambiguous, it sends no quote snapshot. For portfolio positions, the adapter matches the displayed headers, fixed symbol column, and row-aligned values in Atlas's rendered grid. It does not inspect hidden app state, page storage, or network requests.

The current Atlas view places the fixed symbol column and scrolling value columns inside an extra rendered body wrapper. The adapter accounts for that wrapper. If Atlas changes to an unsupported structure, the bridge fails closed and sends no snapshot. Do not broaden access to hidden state or reverse-engineered endpoints as a workaround.

## Trust and freshness

Captured values are a representation of the browser-visible page. They may be delayed, rounded, incomplete, or affected by the Atlas UI. A `captured_at` timestamp records when the DOM was read. It does not prove the exchange timestamp or data entitlement. Midas describes Atlas as offering live data to Atlas users on its [official product page](https://www.getmidas.com/atlas/), but this prototype has not verified a documented third-party market-data API or permission to redistribute values.

The adapter parses the visible positions table and, separately, semantic watchlist tables, ARIA grids, or the observed accessible quote-row layout. The quote parser requires symbol and price fields and rejects position, quantity, and average-cost columns. Optional market, currency, and change fields are retained only when the visible table provides them. A symbol in the local app watchlist is not automatically added to Atlas's own watchlist.

During a user-approved Atlas UI inspection on 2026-12-18, the dashboard showed a built-in `Takip listesi` module and visible quote rows. The rows are rendered as generic five-cell elements without table or grid roles. A price cell exposes `Son fiyat` in its accessible label. The inspection read layout metadata only and retained no ticker, quote, balance, or position values. No symbol was added. The adapter now recognizes this pattern, but the first-cell symbol assumption and extension-to-host capture have not been end-to-end tested against Atlas.

While the bridge is active, the extension checks the already-rendered DOM every 10 seconds and also reacts to DOM changes. This is the local inspection interval. It is not a claim about Atlas's source update cadence. Captured quote snapshots are stored in `latest-atlas-quotes.json`, separately from portfolio positions. `sourceTimestamp` remains `null` until a source-provided timestamp is visibly and reliably identified.

## Setup

See the macOS/Linux developer setup in `README.md`. The current Atlas row structure has been inspected, but this repository's adapter has not yet been installed in Chrome or run against the page. Validate synthetic fixtures, then verify the local capture path without adding instruments or relying on the data for decisions.
