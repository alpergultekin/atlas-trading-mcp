# Security policy

This prototype is unaudited. Do not use it with live-order automation or rely on it as a security boundary.

## Data boundaries

- The extension operates only after an explicit popup action on `https://atlas.getmidas.com`.
- It reads the rendered Atlas positions grid and, after an explicit probe or claimed browser order, visible order-panel controls. It must never inspect cookies, browser storage, hidden React state, network requests, or credentials.
- Browser live orders stay opt-in, fail closed, and are blocked by Kill Switch, DOM calibration, and live guardrails. Paper remains the default.
- The service worker verifies the sender tab origin and validates bounded payloads before forwarding them.
- Native Messaging is restricted to the extension ID entered during per-user installation.
- The native host writes a sanitized snapshot with restrictive file permissions. It has no network client.
- The dashboard binds to loopback and serves no mutation endpoint for broker data.
- MCP tools are read-only. MCP clients may transmit tool results to third-party model providers.

## Reports

Do not include real account values, credentials, session identifiers, or private logs in public issues. Use synthetic fixtures. Report vulnerabilities privately to the repository owner.
