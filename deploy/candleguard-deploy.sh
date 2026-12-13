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
UNIT="/etc/systemd/system/candleguard.service"
UNIT_BACKUP="/root/candleguard.service.$STAMP"
UNIT_BACKED=0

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
  if [[ "$UNIT_BACKED" == "1" && -f "$UNIT_BACKUP" ]]; then
    sudo cp -a "$UNIT_BACKUP" "$UNIT" || true
    sudo systemctl daemon-reload || true
    sudo systemctl restart candleguard || true
    echo "Restored previous candleguard.service."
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

if [[ -f "$UNIT" ]]; then sudo cp -a "$UNIT" "$UNIT_BACKUP"; UNIT_BACKED=1; fi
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
  if ss -lnt '( sport = :8082 )' | grep -q ':8082' && curl -fsS http://127.0.0.1:8082/candleguard/health >/dev/null; then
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

if sudo python3 "$SRC/deploy/nginx_upsert.py" --check "$SITE"; then
  echo "Nginx CANDLEGUARD routes already correct. Skipping updater and reload."
else
  sudo cp -a "$SITE" "$SITE_BACKUP"
  NGINX_CHANGED=1
  sudo python3 "$SRC/deploy/nginx_upsert.py" "$SITE" || rollback "nginx update failed"
  sudo nginx -t || rollback "nginx -t failed"
  sudo systemctl reload nginx || rollback "nginx reload failed"
fi
# Proxy check must hit the HTTPS virtual host. Port 80 only redirects, so a 301 is a failure.
PROXY_HOST="$(python3 - "$SITE" << 'PY'
import sys
from pathlib import Path
text = Path(sys.argv[1]).read_text()
# Prefer the server_name of the HTTPS (443 ssl) server. Ignore the HTTP redirect server.
blocks = []
i = 0
while True:
    j = text.find("server", i)
    if j < 0:
        break
    brace = text.find("{", j)
    if brace < 0:
        break
    depth = 0
    k = brace
    while k < len(text):
        if text[k] == "{":
            depth += 1
        elif text[k] == "}":
            depth -= 1
            if depth == 0:
                k += 1
                break
        k += 1
    block = text[j:k]
    if "443" in block and "ssl" in block.lower():
        blocks.append(block)
    i = k
if len(blocks) != 1:
    raise SystemExit("expected exactly one HTTPS server for proxy health host")
import re
m = re.search(r"server_name\s+([^;]+);", blocks[0])
name = (m.group(1).split()[0] if m else "127.0.0.1").strip()
if name in {"_", "default_server"} or not name:
    name = "127.0.0.1"
print(name)
PY
)" || rollback "could not resolve HTTPS server_name"
PROXY_BODY="$(mktemp)"
PROXY_CODE="$(curl -kfsS --max-redirs 0 --max-time 15 -o "$PROXY_BODY" -w '%{http_code}' -H "Host: ${PROXY_HOST}" "https://127.0.0.1/candleguard/health")" || rollback "proxy health request failed (connection, TLS, or HTTP error)"
[[ "$PROXY_CODE" == "200" ]] || rollback "proxy health HTTP ${PROXY_CODE} (301/4xx/5xx are failures)"
python3 - "$PROXY_BODY" << 'PY' || rollback "proxy health response is not valid CANDLEGUARD health JSON"
import json, sys
path = sys.argv[1]
try:
    data = json.load(open(path))
except Exception:
    raise SystemExit(1)
if not isinstance(data, dict):
    raise SystemExit(1)
# Must be the CANDLEGUARD health object, not an SPA HTML page or an empty 200.
if data.get("process") != "UP":
    raise SystemExit(1)
if "engine" not in data:
    raise SystemExit(1)
PY
rm -f "$PROXY_BODY"

echo "=== POSTFLIGHT ==="
echo "candleguard: $(systemctl is-active candleguard || true)"
echo "shortline-new: $(systemctl is-active shortline-new 2>/dev/null || true)"
echo "legacy shortline: $(systemctl is-active shortline 2>/dev/null || true)"
echo "ISOLATED CANDLEGUARD DEPLOY FINISHED"
