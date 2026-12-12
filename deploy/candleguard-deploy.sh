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
STAMP="$(date -u +%Y%m%d%H%M%S)"
STAGE="$ROOT/staging-$STAMP"
SRC="/tmp/candleguard-src-$STAMP"
SITE_BACKUP="/root/shortline.nginx.$STAMP"
UI="/var/www/candleguard-ui"
UI_BACKUP="/var/www/candleguard-ui.previous-$STAMP"
UI_STAGE="/var/www/candleguard-ui.stage-$STAMP"
PREVIOUS=""
NGINX_CHANGED=0

rollback() {
  local reason="$1"
  echo "ERROR: $reason"
  if [[ -n "$PREVIOUS" ]]; then
    sudo ln -sfn "$PREVIOUS" "$APP" || true
    sudo systemctl restart candleguard || true
    echo "Restored previous release: $PREVIOUS"
  else
    sudo rm -f "$APP" || true
    sudo systemctl stop candleguard || true
    sudo systemctl disable candleguard || true
    echo "First install failed. Stopped new CANDLEGUARD service only."
  fi
  if [[ -d "$UI_BACKUP" ]]; then
    sudo rm -rf "$UI" || true
    sudo mv "$UI_BACKUP" "$UI" || true
    echo "Restored previous frontend: $UI"
  fi
  if [[ "$NGINX_CHANGED" == "1" && -f "$SITE_BACKUP" ]]; then
    sudo cp -a "$SITE_BACKUP" "$SITE" || true
    sudo nginx -t && sudo systemctl reload nginx || true
    echo "Restored Nginx configuration."
  fi
  echo "Shortline services were not modified."
  exit 1
}

echo "=== PREFLIGHT ==="
echo "Requested SHA: $SHA"
echo "shortline-new: $(systemctl is-active shortline-new 2>/dev/null || true)"
echo "legacy shortline: $(systemctl is-active shortline 2>/dev/null || true)"
curl -fsS http://127.0.0.1:8081/health || curl -fsS http://127.0.0.1:8080/health || echo "shortline health unavailable"
echo
if ! sudo -n true 2>/dev/null; then
  echo "ERROR: passwordless root is required for systemd and nginx. Shortline was not modified."
  exit 2
fi

echo "=== BUILD $SHA ==="
rm -rf "$SRC"
git init "$SRC"
git -C "$SRC" remote add origin https://github.com/abhishekmoore/shortline.git
git -C "$SRC" fetch --depth 1 origin "$SHA"
git -C "$SRC" checkout --detach FETCH_HEAD
[[ "$(git -C "$SRC" rev-parse HEAD)" == "$SHA" ]] || rollback "fetched SHA mismatch"
( cd "$SRC/backend" && npm ci && npm run build ) || rollback "backend build failed"
( cd "$SRC/frontend" && npm ci && npm run build ) || rollback "frontend build failed"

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

PREVIOUS="$(readlink -f "$APP" 2>/dev/null || true)"
sudo install -d -o deploy -g deploy "$STAGE"
sudo cp -a "$SRC/backend" "$STAGE/backend"
sudo cp -a "$SRC/frontend/dist" "$STAGE/frontend"
sudo chown -R deploy:deploy "$STAGE"
RELEASE="$RELEASES/${SHA}-${STAMP}"
if [[ -e "$RELEASE" ]]; then rollback "release already exists: $RELEASE"; fi
sudo mv "$STAGE" "$RELEASE"
sudo ln -sfn "$RELEASE" "$APP"
sudo rm -rf "$UI_STAGE"
sudo cp -a "$RELEASE/frontend" "$UI_STAGE"
test -f "$UI_STAGE/index.html" || rollback "staged frontend index missing"
sudo chown -R www-data:www-data "$UI_STAGE" || sudo chown -R deploy:deploy "$UI_STAGE"
if [[ -d "$UI" ]]; then sudo mv "$UI" "$UI_BACKUP"; fi
sudo mv "$UI_STAGE" "$UI" || rollback "frontend publish failed"

sudo tee /etc/systemd/system/candleguard.service >/dev/null << 'UNITEOF'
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
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNITEOF
sudo systemctl daemon-reload
sudo systemctl enable candleguard
sudo systemctl restart candleguard || rollback "candleguard restart failed"
ready=0
for i in $(seq 1 30); do
  if ss -lnt | grep -q ':8082' && curl -fsS http://127.0.0.1:8082/candleguard/health >/dev/null; then
    ready=1
    echo "candleguard ready after ${i}s"
    break
  fi
  echo "waiting for 8082 and /candleguard/health ($i/30)"
  sleep 1
done
if [[ "$ready" != "1" ]]; then
  journalctl -u candleguard -n 40 --no-pager || true
  rollback "port 8082 or local health not ready within 30s"
fi

sudo cp -a "$SITE" "$SITE_BACKUP"
NGINX_CHANGED=1
sudo python3 - << 'PY' || rollback "nginx update failed"
from pathlib import Path
import re
p = Path("/etc/nginx/sites-available/shortline")
text = p.read_text()
block = """  location /candleguard/ {
    proxy_pass http://127.0.0.1:8082/candleguard/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  location /candleguard-ui/ {
    alias /var/www/candleguard-ui/;
    index index.html;
    try_files $uri $uri/ /candleguard-ui/index.html;
  }

"""
text = re.sub(r"\n?  location /candleguard/ \{.*?\n  \}\n", "\n", text, count=1, flags=re.S)
text = re.sub(r"\n?  location /candleguard-ui/ \{.*?\n  \}\n", "\n", text, count=1, flags=re.S)
needle = "  location / {\n"
if text.count(needle) != 1:
    raise SystemExit("expected exactly one SPA location")
p.write_text(text.replace(needle, block + needle, 1))
PY
sudo nginx -t || rollback "nginx -t failed"
sudo systemctl reload nginx || rollback "nginx reload failed"
curl -fsS http://127.0.0.1/candleguard/health >/dev/null || rollback "proxy health failed"

echo "=== POSTFLIGHT ==="
echo "candleguard: $(systemctl is-active candleguard || true)"
echo "shortline-new: $(systemctl is-active shortline-new 2>/dev/null || true)"
echo "legacy shortline: $(systemctl is-active shortline 2>/dev/null || true)"
echo "ISOLATED CANDLEGUARD DEPLOY FINISHED"
