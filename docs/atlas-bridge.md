# Atlas bridge prototype

## Supported capture shape

The extension searches the current Atlas page for visible `<table>` elements or `[role=grid]` / `[role=table]` elements. If none exists, it supports the current rendered Atlas positions grid by matching its displayed headers, fixed symbol column, and row-aligned values. It reads the grid cells already rendered by Atlas, including scroll-clipped rows/columns. It does not inspect hidden app state, page storage, or network requests.

The current Atlas view places the fixed symbol column and scrolling value columns inside an extra rendered body wrapper. The adapter accounts for that wrapper. If Atlas changes to an unsupported structure, the bridge fails closed and sends no snapshot. Do not broaden access to hidden state or reverse-engineered endpoints as a workaround.

## Trust and freshness

Captured values are a representation of the browser-visible page. They may be delayed, rounded, incomplete, or affected by the Atlas UI. A `captured_at` timestamp records when the DOM was read. It does not prove the exchange timestamp or data entitlement. Midas describes Atlas as offering live data to Atlas users on its [official product page](https://www.getmidas.com/atlas/), but this prototype has not verified a documented third-party market-data API or permission to redistribute values.

The current adapter reads the positions table. A symbol in the editable watchlist is not automatically queried for a quote. The UI reports whether the symbol appears in the latest portfolio snapshot and does not invent a price.

During a user-approved Atlas UI inspection on 2026-12-18, the dashboard exposed a built-in `Takip listesi` module with a `Varlıkları ara` control. The module was added to the active workspace. No quote rows appeared before an instrument was selected. No instrument was selected because doing so would change the account's saved Atlas watchlist. Quote column labels, a source timestamp, and update cadence remain unverified. The inspection did not capture or retain account balances or position values.

## Setup

See the macOS/Linux developer setup in `README.md`. The current Atlas page's grid structure has been inspected, but this repository's adapter has not yet been installed in Chrome or run against the page. Validate synthetic fixtures, then compare a few rows manually before relying on results.
