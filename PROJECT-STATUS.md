# Project status — 2026-12-18

## Implemented in v0.2.7

- User-started Chrome extension reads rendered Atlas portfolio and supported visible quote rows, then forwards separate validated snapshots through a per-user Native Messaging host.
- Local dashboard displays every position row in the latest received snapshot. Portfolio chart intentionally displays the first 12 rows.
- Virtualized Atlas tables can expose only rows currently loaded in the page. The snapshot count reports captured page rows and does not claim that unloaded Atlas rows were captured.
- Dashboard offers four selectable modes. Analysis, Paper Trading, Assisted, and Autonomous Live. Live mode remains locked because the project has no authorized broker order adapter.
- Paper account offers configurable virtual capital, order value limit, daily loss percent, and per-position stop threshold. The ledger and controls are local to the browser.
- Assisted mode creates a draft and needs a separate user approval before applying a simulated order. Paper buys and sells use a fresh visible Atlas USD quote. Stop thresholds are simulated and cannot guarantee an execution price.
- AI Council navigation now opens a four-lens local rules preview covering portfolio capture, concentration, quote freshness, and execution safety. It sends no data to external providers and does not call an LLM.
- Council can apply a local SOXL wait plan to Paper Trading. It never opens a position automatically and remains no-entry without fresh SOXL quotes and usable trend history.
- Optional MCP server exposes read-only connection, portfolio, and visible quote tools.

## Verification

- `npm run verify` includes parser, snapshot, native host, paper trading, and local council tests.
- Live portfolio and a visible Atlas watchlist quote have been received by the local API. Atlas source market timestamps remain unavailable.
- Live order execution has not been implemented or enabled. No real orders were placed.
- Static security checks pass, but this is not an independent security audit.

## Still pending

- Determine whether Atlas has loaded every row in the account when using a virtualized view. This bridge reads visible, rendered page data only.
- Add LLM provider adapters only after choosing a provider and approving any external transfer of portfolio data.
- Add a broker order adapter only for an authorized, documented API with order preview, firm risk checks, an emergency stop, and an explicit live enable workflow.
- Confirm the permitted use of captured Atlas data for external display or automation.
- Verify MCP server operation against the declared official SDK 2.x runtime.
- Build a signed desktop installer. The current dashboard is a local web app, not a `.dmg` or `.exe`.
