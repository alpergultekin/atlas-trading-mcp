# Contributing

Thanks for helping improve Atlas Trading MCP.

## Before opening a pull request

1. Keep broker credentials and real portfolio exports out of commits.
2. Keep Atlas access limited to user-visible rendered data unless a documented, authorized API is added.
3. Do not add order placement, cancellation, or modification to the read-only data bridge.
4. Add tests for parsers, stale-data handling, and risk rules.
5. Run `npm run verify`.
6. Describe the data source, network access, permissions, and privacy implications of any new dependency.

Use synthetic fixtures in tests and documentation.
