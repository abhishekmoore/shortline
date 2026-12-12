# CANDLEGUARD 1M

Independent second bot. It does not use Shortline credentials, database, locks, or orders.

## Runtime
- Process: candleguard.service
- Working directory: /opt/shortline-new/backend
- Env file: /opt/candleguard/.env
- Database: /opt/candleguard/data/candleguard.db
- Port: 8082
- Health: /candleguard/health

## Live blockers
- Hedge/dual-side mode is unverified. Entries stay blocked.
- CANDLEGUARD_LIVE_ORDERS defaults to false.
- Account identity must match SHYTOON_SUBACCOUNT_DELTA_ID.
- Do not deploy or enable live orders without separate approval.
