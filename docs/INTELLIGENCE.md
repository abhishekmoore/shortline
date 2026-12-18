# SHORTLINE INTELLIGENCE

Read-only analysis service. It does not place orders and does not change SHORTLINE trading rules.

Port 8082 is used by CANDLEGUARD, so this service uses 8083.

## Environment

- INTELLIGENCE_PORT=8083
- INTELLIGENCE_DATABASE_PATH=/opt/shortline-intelligence/data/intelligence.db

No exchange keys are required. If candle history is not supplied, the analysis marks the source unavailable.

## Build

```
cd backend && npm ci && npm run build
cd ../frontend && npm ci && npm run build
```

## Run locally

```
cd backend && INTELLIGENCE_PORT=8083 npm run start:intelligence
curl -fsS http://127.0.0.1:8083/intelligence/health
```

## Deploy, without touching shortline-new

```
sudo mkdir -p /opt/shortline-intelligence
sudo rsync -a --exclude node_modules ./ /opt/shortline-intelligence/
cd /opt/shortline-intelligence/backend && npm ci && npm run build
sudo cp deploy/shortline-intelligence.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now shortline-intelligence
curl -fsS http://127.0.0.1:8083/intelligence/health
```

Do not restart shortline-new.service.

## Workflow

Market candles -> Opportunity Hunter -> Miss Analysis -> Strategy Research -> versioned recommendation. A recommendation stays pending until a human approves it. Approval does not change the trading engine.
