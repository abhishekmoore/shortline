# DELTA SCALPER AI

Independent multi-agent Delta Exchange India scalping service. This initial branch is a **shadow-mode research and signal pipeline**. It does not place, edit, cancel, or close orders.

## Agents
1. Scout — product eligibility, spread, liquidity and data quality.
2. News — event feed interface placeholder; currently reports unavailable and never invents headlines.
3. Sentiment — explicitly labelled price-action proxy; no social feed is connected.
4. Charts — deterministic 1m trigger with 5m EMA regime and 15m direction filter; closed candle breakout only.
5. Risk — hard-coded, non-LLM gate; rejects missing equity, unknown isolated-margin state, stale data, invalid levels or an existing position.
6. Decision — only emits a shadow candidate after the Risk gate.
7. Execution — intentionally absent/disabled in this release.

## Safety defaults
- `TRADING_MODE=SHADOW`
- `LIVE_ORDERS_ENABLED=false`
- isolated margin required by configuration; account mode is NOT yet verified by this service
- one global position maximum
- 1% equity risk ceiling and 5% margin ceiling are configuration caps, not guarantees
- no credentials are required for public market-data scanning; if provided, they are used only for signed read requests
- no transfer/withdrawal capability

## Run on the VPS
```bash
cd /opt/delta-scalper-ai
cp .env.example .env
# Keep TRADING_MODE=SHADOW and LIVE_ORDERS_ENABLED=false
npm install
npm run build
npm start
```

Start scanning with `POST /control/start`; stop scanning with `POST /control/stop`. Protect these control routes behind localhost/VPS firewall and an authenticated reverse proxy before any remote exposure. The initial service does not provide authentication.

## Next implementation gates before any live trading
- verify sub-account identity using a dedicated read-only API key first
- verify the account-level margin mode is ISOLATED; Delta documents margin mode as account/sub-account level
- reconcile exchange positions and open orders before every entry
- finish risk-based quantity calculation using contract value, minimum size, tick size, fees and slippage
- implement idempotent entry, fill reconciliation, reduce-only protective exits and emergency flattening
- verify stop-loss and take-profit orders are exchange-confirmed and correctly sized
- add authenticated control plane, monitoring, restart recovery, alerting, deterministic replay/backtests and fault-injection tests
- review the complete diff and run tests against Delta testnet before a separately approved production activation

Never put real keys in Git, prompts, logs, screenshots or chat. Store the VPS `.env` with owner-only permissions and whitelist the VPS static IP on the Delta API key.
