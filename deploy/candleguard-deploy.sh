#!/usr/bin/env bash
# Isolated CANDLEGUARD deploy. Never touches or restarts Shortline.
set -euo pipefail

SHA="${DEPLOY_SHA:?DEPLOY_SHA required}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "ERROR: DEPLOY_SHA must be 40 hex characters"; exit 1; }

ROOT="/opt/candleguard"
APP="$ROOT/app"
RELEASES="$ROOT/releases"
ENV_FILE="$ROOT/.env"
DATA="$ROOT/data"
SITE="/etc/nginx/sites-available/shortline"
UNIT_DST="/etc/systemd/system/candleguard.service"
STAMP="$(date -u +%Y%m%d%H%M%S)"
STAGE="$ROOT/staging-$STAMP"
SRC="/tmp/candleguard-src-$STAMP"

echo "=== PREFLIGHT ==="
echo "Requested SHA: $SHA"
echo "shortline-new -> $(readlink -f /opt/shortline-new 2>/dev/null || echo missing)"
echo "shortline-new: $(systemctl is-active shortline-new 2>/dev/null || true)"
echo "legacy shortline: $(systemctl is-active shortline 2>/dev/null || true)"
echo "--- Shortline health before ---"
curl -fsS http://127.0.0.1:8081/health || curl -fsS http://127.0.0.1:8080/health || echo "shortline health unavailable"
echo
echo "--- ports ---"
ss -lnt | grep -E ':8080|:8081|:8082' || true
df -h /opt
echo "--- nginx site ---"
ls -l "$SITE" 2>/dev/null || echo "site missing"
echo "--- candleguard ---"
ls -ld "$ROOT" "$APP" "$DATA" "$ENV_FILE" 2>/dev/null || echo "candleguard path not fully present"

if ! sudo -n true 2>/dev/null; then
  echo "ERROR: passwordless root is required for systemd and nginx."
  echo "Shortline was not modified."
  exit 2
fi

echo "=== BUILD $SHA ==="
rm -rf "$SRC"
git init "$SRC"
git -C "$SRC" remote add origin https://github.com/abhishekmoore/shortline.git
git -C "$SRC" fetch --depth 1 origin "$SHA"
git -C "$SRC" checkout --detach FETCH_HEAD
ACTUAL="$(git -C "$SRC" rev-parse HEAD)"
[[ "$ACTUAL" == "$SHA" ]] || { echo "ERROR: fetched $ACTUAL, expected $SHA"; exit 1; }
cd "$SRC/backend"
npm ci
npm run build
cd "$SRC/frontend"
npm ci
npm run build

sudo install -d -o deploy -g deploy -m 0750 "$ROOT" "$RELEASES" "$DATA"
if [[ ! -f "$ENV_FILE" ]]; then
  sudo tee "$ENV_FILE" >/dev/null << 'ENVEOF'
SHYTOON_SUBACCOUNT_DELTA_ID=
SHYTOON_SUBACCOUNT_DELTA_KEY=
SHYTOON_SUBACCOUNT_DELTA_SECRET=
CANDLEGUARD_ENABLED=true
CANDLEGUARD_LIVE_ORDERS=false
CANDLEGUARD_TIMEFRAME=1m
CANDLEGUARD_MAX_ACTIVE_CYCLES=1
CANDLEGUARD_PORT=8082
CANDLEGUARD_DATABASE_PATH=/opt/candleguard/data/candleguard.db
ENVEOF
  sudo chown deploy:deploy "$ENV_FILE"
  sudo chmod 600 "$ENV_FILE"
  echo "Created placeholder env. Live orders false."
else
  echo "Existing env preserved."
fi
if sudo grep -q '^CANDLEGUARD_LIVE_ORDERS=true$' "$ENV_FILE"; then
  echo "ERROR: live orders are enabled. Refusing deploy."
  exit 1
fi

PREVIOUS="$(readlink -f "$APP" 2>/dev/null || true)"
sudo install -d -o deploy -g deploy "$STAGE"
sudo cp -a "$SRC/backend" "$STAGE/backend"
sudo cp -a "$SRC/frontend/dist" "$STAGE/frontend"
sudo chown -R deploy:deploy "$STAGE"
RELEASE="$RELEASES/$SHA"
if [[ ! -d "$RELEASE" ]]; then
  sudo mv "$STAGE" "$RELEASE"
else
  sudo rm -rf "$STAGE"
fi
if [[ -d "$APP" && ! -L "$APP" ]]; then
  sudo mv "$APP" "$ROOT/app.previous-$STAMP"
  echo "Preserved previous app at $ROOT/app.previous-$STAMP"
fi
sudo ln -sfn "$RELEASE" "$APP"

sudo tee "$UNIT_DST" >/dev/null << 'UNITEOF'
[Unit]
Description=CANDLEGUARD 1M Trading Engine
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=deploy
Group=deploy
WorkingDirectory=/opt/candleguard/app/backend
EnvironmentFile=/opt/candleguard/.env
ExecStart=/usr/bin/node dist/candleguard/main.js
Restart=always
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=60
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNITEOF
sudo systemctl daemon-reload
sudo systemctl enable candleguard
if ! sudo systemctl restart candleguard || ! ss -lnt | grep -q ':8082' || ! curl -fsS http://127.0.0.1:8082/candleguard/health >/dev/null; then
  echo "ERROR: candleguard failed health verification"
  if [[ -n "${PREVIOUS:-}" ]]; then
    sudo ln -sfn "$PREVIOUS" "$APP"
    sudo systemctl restart candleguard || true
    echo "Restored previous release: $PREVIOUS"
  else
    sudo rm -f "$APP"
    sudo systemctl stop candleguard || true
    echo "First install failed. Removed new symlink and stopped service."
  fi
  exit 1
fi

SITE_BACKUP="/root/shortline.nginx.$STAMP"
sudo cp -a "$SITE" "$SITE_BACKUP"
if ! sudo grep -q 'location /candleguard/' "$SITE"; then
  sudo python3 - << 'PY'
from pathlib import Path
p = Path("/etc/nginx/sites-available/shortline")
text = p.read_text()
block = """  location /candleguard/ {
    proxy_pass http://127.0.0.1:8082;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  location /candleguard-ui/ {
    alias /opt/candleguard/app/frontend/;
    index index.html;
    try_files $uri $uri/ /candleguard-ui/index.html;
  }

"""
needle = "  location / {\n"
if text.count(needle) != 1:
    raise SystemExit("ERROR: expected exactly one SPA location")
p.write_text(text.replace(needle, block + needle, 1))
PY
fi
if ! sudo nginx -t; then
  sudo cp -a "$SITE_BACKUP" "$SITE"
  echo "ERROR: nginx -t failed. Site restored. Nginx not reloaded."
  exit 1
fi
sudo systemctl reload nginx

echo "=== POSTFLIGHT ==="
sleep 3
echo "candleguard: $(systemctl is-active candleguard || true)"
ss -lnt | grep ':8082' || echo "8082 not listening"
curl -fsS http://127.0.0.1:8082/candleguard/health || echo "local health failed"
echo
curl -fsS http://127.0.0.1/candleguard/health || echo "proxy health failed"
echo
echo "live orders line present: $(sudo grep -c '^CANDLEGUARD_LIVE_ORDERS=false$' "$ENV_FILE" || true)"
echo "database path configured: $(sudo grep -c '^CANDLEGUARD_DATABASE_PATH=/opt/candleguard/data/candleguard.db$' "$ENV_FILE" || true)"
echo "--- Shortline after ---"
echo "shortline-new: $(systemctl is-active shortline-new 2>/dev/null || true)"
echo "legacy shortline: $(systemctl is-active shortline 2>/dev/null || true)"
curl -fsS http://127.0.0.1:8081/health || curl -fsS http://127.0.0.1:8080/health || echo "shortline health unavailable"
echo
echo "ISOLATED CANDLEGUARD DEPLOY FINISHED"
