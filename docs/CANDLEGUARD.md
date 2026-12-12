# CANDLEGUARD 1M

Independent second bot. It does not use Shortline credentials, database, locks, or orders.

## Runtime
- Process: candleguard.service (runs as `deploy`)
- Working directory: /opt/candleguard/app/backend (symlink to a release under /opt/candleguard/releases/<sha>-<timestamp>)
- Env file: /opt/candleguard/.env
- Database: /opt/candleguard/data/candleguard.db
- Port: 8082
- Health: /candleguard/health

## Which release is running?
`/candleguard/health` returns `build` with the release `sha` and `builtAt`, read from the resolved
release directory. `sha: "unknown"` means the service is not running from a deploy-script release.
If `build.sha` does not match the commit you expect, the deploy did not activate (the deploy script
rolls back to the previous release when any later step fails) â check the workflow log.

## Reading /candleguard/health
- `marketData`: FRESH, PARTIAL, NO_NEW_CANDLE or STALE. STALE with `lastCandleTs: null` means no candle has ever been retrieved.
- `lastScanFailures`: up to 5 symbols that failed in the latest scan, with the reason and error (for example `DELTA_CANDLES_429`).
- `scanner`, `lastPollAt`, `fetchCount`, `failureCount`: scanner liveness. Missing from the response means an old build is running.
- `lastError`: the single most important blocker right now. Scan state changes are also written to the journal as `candleguard_scan` JSON lines.
- `/candleguard/signals` and `/candleguard/cycles` return HTTP 500 with the error message if the database cannot be queried; an empty list always means no rows.

## Live blockers
- Hedge/dual-side mode is unverified. Entries stay blocked.
- Entries also require a verified account, clean reconciliation, fresh market data and CANDLEGUARD_LIVE_ORDERS=true.
- CANDLEGUARD_LIVE_ORDERS defaults to false. Keep it false until order execution is implemented and reviewed.
- Account identity must match SHYTOON_SUBACCOUNT_DELTA_ID.
- Cycle creation and order placement are not implemented yet; signals are recorded but no cycle is opened.
- Do not deploy or enable live orders without separate approval.
