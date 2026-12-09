# SHORTLINE Operations

## Deployment (VPS)

1. Install Node 20+, build tools for better-sqlite3.
2. Clone or copy the repository.
3. `cd backend && npm ci && npm run build`
4. Create systemd unit pointing to `node dist/server.js`.
5. Configure reverse proxy (Caddy or nginx) with HTTPS.
6. Set `.env` with live credentials. Whitelist the VPS IP on the Delta API key.
7. Ensure isolated margin mode is active on the account.

## Recovery on Restart

On startup the system must:
1. Connect to the database.
2. Authenticate with Delta.
3. Fetch actual positions and open orders.
4. Reconcile with database state.
5. Resume position management.
6. Keep new entries disabled until reconciliation succeeds.

## Emergency Close

Requires authenticated confirmation and verifies resulting position is flat.

## Backups

Copy `data/shortline.db` regularly (WAL mode — use `sqlite3 .backup` or copy both db and -wal/-shm).
