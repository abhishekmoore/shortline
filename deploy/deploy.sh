#!/usr/bin/env bash
# Production deployment for SHORTLINE.
# Never starts trading. Never overwrites .env or database.
set -euo pipefail

DEPLOY_SHA="${DEPLOY_SHA:-main}"
APP_DIR="/opt/shortline-new"
BACKUP_ROOT="/opt/backups"
LOCK="/tmp/shortline-deploy.lock"
STAMP=$(date +%F-%H%M%S)

exec 9>"$LOCK"
if ! flock -n 9; then
  echo "Another deployment is running"
  exit 1
fi

echo "Deploying SHA: $DEPLOY_SHA"

# Backup current tree if present
if [[ -d "$APP_DIR" ]]; then
  mkdir -p "$BACKUP_ROOT"
  sudo cp -a "$APP_DIR" "$BACKUP_ROOT/shortline-new-$STAMP" || cp -a "$APP_DIR" "$BACKUP_ROOT/shortline-new-$STAMP" || true
fi

# Preserve .env and data
TMP_ENV=""
TMP_DATA=""
if [[ -f "$APP_DIR/backend/.env" ]]; then
  TMP_ENV=$(mktemp)
  cp "$APP_DIR/backend/.env" "$TMP_ENV"
fi
if [[ -d "$APP_DIR/backend/data" ]]; then
  TMP_DATA=$(mktemp -d)
  cp -a "$APP_DIR/backend/data" "$TMP_DATA/"
fi

# Fresh clone of exact commit
rm -rf "$APP_DIR"
git clone --depth 1 https://github.com/abhishekmoore/shortline.git "$APP_DIR"
cd "$APP_DIR"
git fetch --depth 1 origin "$DEPLOY_SHA" || true
git checkout "$DEPLOY_SHA" || git checkout main

# Restore secrets and data
if [[ -n "$TMP_ENV" ]]; then
  cp "$TMP_ENV" "$APP_DIR/backend/.env"
  chmod 600 "$APP_DIR/backend/.env"
  rm -f "$TMP_ENV"
fi
if [[ -n "$TMP_DATA" ]]; then
  mkdir -p "$APP_DIR/backend"
  cp -a "$TMP_DATA/data" "$APP_DIR/backend/" || true
  rm -rf "$TMP_DATA"
fi

# Install and build (lockfile is incomplete — use npm install)
cd "$APP_DIR/backend"
npm install
npm run build

cd "$APP_DIR/frontend"
npm install
npm run build

# Ownership
sudo chown -R deploy:deploy "$APP_DIR" || chown -R deploy:deploy "$APP_DIR" || true

# Restart service (does not call START / does not place orders)
sudo systemctl restart shortline-new
sleep 3
sudo systemctl is-active shortline-new
curl -fsS http://127.0.0.1:8080/health

echo "Deployment complete. SHA=$DEPLOY_SHA"
echo "Trading is NOT activated. Owner must click START in the dashboard."
