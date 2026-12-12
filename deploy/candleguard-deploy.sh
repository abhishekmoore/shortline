#!/usr/bin/env bash
# Isolated CANDLEGUARD install. Never replaces or restarts Shortline.
set -euo pipefail

SHA="${DEPLOY_SHA:?DEPLOY_SHA required}"
APP="/opt/candleguard/app"
ENV_FILE="/opt/candleguard/.env"
DATA="/opt/candleguard/data"
UNIT_SRC="/tmp/candleguard.service"
NGINX_SNIPPET="/tmp/nginx-candleguard.conf"

echo "=== CANDLEGUARD ISOLATED AUDIT ==="
echo "SHA: $SHA"
echo "shortline-new -> $(readlink -f /opt/shortline-new 2>/dev/null || echo missing)"
echo "shortline-new active: $(systemctl is-active shortline-new 2>/dev/null || true)"
echo "legacy shortline active: $(systemctl is-active shortline 2>/dev/null || true)"
echo "--- Shortline health before ---"
curl -fsS http://127.0.0.1:8081/health || curl -fsS http://127.0.0.1:8080/health || echo "shortline health unavailable"
echo
echo "--- ports ---"
ss -lnt | grep -E ':8080|:8081|:8082' || true
echo "--- disk/mem ---"
df -h /opt
free -h
echo "--- candleguard dir ---"
ls -ld /opt/candleguard /opt/candleguard/data /opt/candleguard/.env 2>/dev/null || echo "candleguard path not fully present"
echo "id: $(id)"

if ! sudo -n true 2>/dev/null; then
  echo "ERROR: isolated install needs passwordless root for systemd and nginx."
  echo "Shortline was not modified. Stopping before any install."
  exit 2
fi

echo "=== INSTALL ==="
sudo mkdir -p "$APP" "$DATA" /opt/candleguard
sudo chown -R deploy:deploy /opt/candleguard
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
  echo "Created placeholder env. Live orders false. Credentials empty."
else
  echo "Existing env preserved. Live-order flag not changed."
fi

rm -rf /tmp/candleguard-src
git clone --depth 1 --branch feature/candleguard-1m https://github.com/abhishekmoore/shortline.git /tmp/candleguard-src
cd /tmp/candleguard-src
git fetch --depth 1 origin "$SHA"
git checkout "$SHA"
cd backend
npm ci
npm run build
rm -rf "$APP"
mkdir -p "$APP"
cp -a /tmp/candleguard-src/backend "$APP/backend"
cp -a /tmp/candleguard-src/deploy "$APP/deploy"

sudo cp "$UNIT_SRC" /etc/systemd/system/candleguard.service
sudo systemctl daemon-reload
sudo systemctl enable candleguard
sudo systemctl restart candleguard
sleep 3
echo "candleguard active: $(systemctl is-active candleguard || true)"

if ! grep -q "location /candleguard/" /etc/nginx/sites-enabled/* /etc/nginx/conf.d/* /etc/nginx/nginx.conf 2>/dev/null; then
  echo "Nginx snippet is present at $NGINX_SNIPPET. Manual include still required if no writable site file is detected."
fi
sudo nginx -t
sudo systemctl reload nginx || echo "nginx reload skipped"

echo "=== VERIFY ==="
ss -lnt | grep ':8082' || echo "8082 not listening"
curl -fsS http://127.0.0.1:8082/candleguard/health || echo "local health failed"
echo
echo "--- Shortline health after ---"
curl -fsS http://127.0.0.1:8081/health || curl -fsS http://127.0.0.1:8080/health || echo "shortline health unavailable"
echo
echo "shortline-new active after: $(systemctl is-active shortline-new 2>/dev/null || true)"
echo "legacy shortline active after: $(systemctl is-active shortline 2>/dev/null || true)"
echo "ISOLATED DEPLOY FINISHED"
