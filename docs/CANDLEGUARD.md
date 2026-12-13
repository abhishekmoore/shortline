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

## Entry permission (one gate)
`backend/src/candleguard/entryGate.ts` is the only place that decides whether entries may be taken, and
`engine.canEnter()` is the only way the engine asks it. Entries are allowed only when ALL of these are
positively proven (anything missing, mistyped or unknown counts as not proven, and an exception inside
the gate blocks):
- engine state is RUNNING and the scanner is running (`ENGINE_NOT_RUNNING`, `SCANNER_NOT_RUNNING`)
- account identity verified (`ACCOUNT_UNVERIFIED`)
- reconciliation OK (`RECONCILIATION_NOT_OK`)
- hedge mode verified (`HEDGE_MODE_UNVERIFIED`)
- the latest scan is FRESH (`MARKET_DATA_NOT_FRESH`) and completed within 90s (`SCAN_NOT_RECENT`)
- `CANDLEGUARD_LIVE_ORDERS` is true (`LIVE_ORDERS_DISABLED`)

`start()`/`resume()` discard every previously proven fact and re-prove it, so a failed restart can never
leave stale "verified" flags behind. `/candleguard/health` reports `entriesEnabled` from a live
evaluation of the gate and lists what is blocking in `entryBlockers`.

## Reading /candleguard/health
- `build`: release `sha`/`builtAt` of the code that is actually running, taken from the resolved working
  directory (`/opt/candleguard/releases/<sha>-<stamp>`). `sha: "unknown"` means it is not running from a
  timestamped deploy-script release (a development checkout or the legacy manual install). If it does not
  match the commit you expect, the deploy did not activate: the deploy script rolls back when any later step
  fails, so check the workflow log.
- `marketData`: FRESH, PARTIAL, NO_NEW_CANDLE or STALE. STALE with `lastCandleTs: null` means no candle has ever been retrieved.
- `lastScanFailures`: up to 5 failures from the latest scan only (`failureCount` is the total), with reason and a truncated error such as `DELTA_CANDLES_429`.
- `entryBlockers`: the exact gate requirements that are not currently satisfied.
- `scanner`, `lastPollAt`, `fetchCount`, `failureCount`: scanner liveness. Missing from the response means an old build is running.
- `lastError`: the highest-priority blocker or failure right now.
- Journal: one JSON line per state change (`candleguard_scan_state`, `candleguard_scan_recovered`), not per poll; `candleguard_scan_error` / `candleguard_start_failed` on stderr. Credentials, headers and env values are never logged.

## API errors
`/candleguard/signals` and `/candleguard/cycles` return `200 {ok:true, <list>, count}` only when the query
succeeded, so an empty list always means zero rows. A failed query returns `500 {ok:false, error:"DATABASE_ERROR"}`
with no list or count keys. SQL text, file paths and stack traces are written to the server journal
(`candleguard_api_error`) and never sent to clients; the same applies to the control endpoints
(`INTERNAL_ERROR`) and malformed request bodies (`BAD_REQUEST`).

## Live blockers
- Hedge/dual-side mode is unverified (`hedgeCapability()` is hard-coded to unverified). Entries stay blocked.
- Cycle creation and order placement are NOT implemented: signals are recorded, but no cycle is opened and no order can be sent. The engine is not production-ready for trading.
- CANDLEGUARD_LIVE_ORDERS defaults to false. Keep it false until order execution is implemented and reviewed.
- Account identity must match SHYTOON_SUBACCOUNT_DELTA_ID.
- `POST /candleguard/start|stop|resume|force-stop` have no authentication. They cannot bypass the entry gate, but anyone who can reach the port can stop the engine or trigger a re-verification.
- Do not deploy or enable live orders without separate approval.
