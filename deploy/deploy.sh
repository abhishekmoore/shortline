#!/usr/bin/env bash
# Production deployment for SHORTLINE.
# Never starts trading. Never overwrites .env or database.
# Never touches /opt/shortline.
set -euo pipefail

DEPLOY_SHA="${DEPLOY_SHA:-main}"
APP_DIR="/opt/shortline-new"
BACKUP_ROOT="/opt/backups"
LOCK="/tmp/shortline-deploy.lock"
STAMP=$(date +%F-%H%M%S)
STAGING="/tmp/shortline-staging-$STAMP"

exec 9>"$LOCK"
if ! flock -n 9; then
  echo "ERROR: Another deployment is running"
  exit 1
fi

echo "Deploying SHA: $DEPLOY_SHA"

# Refuse to run if the old trading service is still active
if systemctl is-active --quiet shortline 2>/dev/null; then
  echo "ERROR: Old service 'shortline' is active. Stop it before deploying the new service."
  exit 1
fi

# Ensure backup root exists
mkdir -p "$BACKUP_ROOT"

# Preserve persistent data before any replacement
TMP_ENV=""
TMP_DATA=""
TMP_LOGS=""
if [[ -f "$APP_DIR/backend/.env" ]]; then
  TMP_ENV=$(mktemp)
  cp -a "$APP_DIR/backend/.env" "$TMP_ENV"
fi
if [[ -d "$APP_DIR/backend/data" ]]; then
  TMP_DATA=$(mktemp -d)
  cp -a "$APP_DIR/backend/data" "$TMP_DATA/"
fi
if [[ -d /var/log/shortline ]]; then
  TMP_LOGS=$(mktemp -d)
  cp -a /var/log/shortline "$TMP_LOGS/" 2>/dev/null || true
fi

# Backup existing tree if it has content. Fail hard if backup fails.
if [[ -d "$APP_DIR" && -n "$(ls -A "$APP_DIR" 2>/dev/null || true)" ]]; then
  echo "Backing up existing $APP_DIR"
  if ! sudo cp -a "$APP_DIR" "$BACKUP_ROOT/shortline-new-$STAMP"; then
    echo "ERROR: Backup failed. Aborting deployment. Existing directory left untouched."
    exit 1
  fi
  echo "Backup created: $BACKUP_ROOT/shortline-new-$STAMP"
fi

# Clone into staging. Never delete APP_DIR until staging is ready.
rm -rf "$STAGING"
git clone --depth 1 https://github.com/abhishekmoore/shortline.git "$STAGING"
cd "$STAGING"
git fetch --depth 1 origin "$DEPLOY_SHA"
git checkout "$DEPLOY_SHA"

# Build in staging
cd "$STAGING/backend"
npm install
npm run build

cd "$STAGING/frontend"
npm install
npm run build

# Restore preserved data into staging
if [[ -n "$TMP_ENV" ]]; then
  cp -a "$TMP_ENV" "$STAGING/backend/.env"
  chmod 600 "$STAGING/backend/.env"
  rm -f "$TMP_ENV"
fi
if [[ -n "$TMP_DATA" ]]; then
  mkdir -p "$STAGING/backend"
  cp -a "$TMP_DATA/data" "$STAGING/backend/"
  rm -rf "$TMP_DATA"
fi

# Atomic replace: only after staging build succeeded
if [[ -d "$APP_DIR" ]]; then
  mv "$APP_DIR" "$APP_DIR.old-$STAMP"
fi
mv "$STAGING" "$APP_DIR"
rm -rf "$APP_DIR.old-$STAMP" 2>/dev/null || true

# Ownership
sudo chown -R deploy:deploy "$APP_DIR" || chown -R deploy:deploy "$APP_DIR"

# Ensure systemd unit exists before restart
if [[ ! -f /etc/systemd/system/shortline-new.service ]]; then
  echo "ERROR: shortline-new.service not installed. Run bootstrap once as root first."
  exit 1
fi

# Restart (does not call START / does not place orders)
sudo systemctl daemon-reload
sudo systemctl enable shortline-new
sudo systemctl restart shortline-new
sleep 4
if ! sudo systemctl is-active --quiet shortline-new; then
  echo "ERROR: shortline-new failed to start"
  sudo systemctl status shortline-new --no-pager || true
  exit 1
fi

if ! curl -fsS http://127.0.0.1:8080/health; then
  echo "ERROR: Health check failed"
  exit 1
fi

echo "Deployment complete. SHA=$DEPLOY_SHA"
echo "Trading is NOT activated. Owner must click START in the dashboard."
