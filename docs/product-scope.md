# Product scope

## Product goal

Build an open-source, local-first trading research and strategy platform. Atlas is the primary source for this user's portfolio and supported market data. The design should support configurable GPT, Claude, Gemini, Grok, and local models without giving an LLM direct authority over risk rules.

## User experience

- A desktop dashboard manages data connections, watchlists, analysis, paper trading, and risk settings.
- A browser extension connects only to a user-authorized Atlas tab.
- An MCP server exposes structured data and analysis to compatible LLM clients.
- Users can add stocks and ETFs beyond the initial sample list.
- Watchlist membership is separate from any trading permission.

## Operating modes

1. **Analysis:** Read market and portfolio data, with no order tools.
2. **Paper trading:** Simulate strategies with synthetic or sourced data. No real money.
3. **Assisted trading:** Prepare a plan for a user to review.
4. **Autonomous live execution:** Future optional mode, off by default, requiring an authorized broker integration, user-set limits, an explicit enable flow, an emergency stop, and independent risk checks.

The current prototype implements the connection proof of concept and a dashboard shell. It does not implement real-money execution or the LLM provider adapters.

## Ownership and publication

- Intended GitHub owner: `alpergultekin`
- Intended repository: `atlas-trading-mcp`
- Intended license: MIT
- Public development repository: [alpergultekin/atlas-trading-mcp](https://github.com/alpergultekin/atlas-trading-mcp). The published source is an early prototype and has not had an independent security review.
