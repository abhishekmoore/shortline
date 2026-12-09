# SHORTLINE — Owner Activation Checklist

Before enabling live trading:

1. Populate `/opt/shortline/backend/.env` with:
   - DELTA_API_KEY
   - DELTA_API_SECRET
   - ADMIN_USERNAME
   - ADMIN_PASSWORD
   - Confirm TRADING_MODE=LIVE, MARGIN_MODE=ISOLATED, POSITION_SIDE=SHORT

2. Whitelist the VPS public IP on the Delta API key.

3. Confirm the account is set to isolated margin mode.

4. Run the service:
   ```
   sudo systemctl start shortline
   sudo systemctl status shortline
   ```

5. Open the dashboard, log in, and click START.
   - System will reconcile any existing positions.
   - New entries stay disabled if a position is already open.

6. Monitor:
   - `/health`
   - Dashboard agent status and candidate queue
   - Logs in `/var/log/shortline/`

7. Emergency close is available from the dashboard (requires explicit confirmation).

**Execution is currently gated** in `orchestrator.ts` (the `executeShort` call is commented).  
Remove the comment only after you have reviewed the protective-order path and are ready for live orders.

No paper mode exists. Once uncommented and started with valid credentials, the system will place real SHORT orders on Delta Exchange India.
