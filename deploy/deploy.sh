#!/usr/bin/env bash
# Production deployment for SHORTLINE.
# Never starts trading. Never overwrites .env or database.
# Never touches /opt/shortline.
set -euo pipefail

DEPLOY_SHA="${DEPLOY_SHA:-}"
APP_DIR="/opt/shortline-new"
BACKUP_ROOT="/opt/backups"
LOCK="/tmp/shortline-deploy.lock"
STAMP=$(date +%F-%H%M%S)
STAGING_PARENT="/opt/shortline-staging"
STAGING="$STAGING_PARENT/$STAMP"
PREVIOUS=""
TMP_ENV=""
TMP_DATA=""

cleanup() {
  local rc=$?
  # Remove only this run's temporary copies and staging. Never touch production paths.
  [[ -n "$TMP_ENV" && -f "$TMP_ENV" ]] && rm -f "$TMP_ENV" || true
  [[ -n "$TMP_DATA" && -d "$TMP_DATA" ]] && rm -rf "$TMP_DATA" || true
  [[ -n "$STAGING" && -d "$STAGING" ]] && rm -rf "$STAGING" || true
  exit "$rc"
}
trap cleanup EXIT

exec 9>"$LOCK"
if ! flock -n 9; then
  echo "ERROR: Another deployment is running"
  exit 1
fi

# Require a full 40-char SHA
if [[ ! "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: DEPLOY_SHA must be exactly 40 hexadecimal characters"
  exit 1
fi

echo "Deploying SHA: $DEPLOY_SHA"

# Refuse to run if the old trading service is still active
if systemctl is-active --quiet shortline 2>/dev/null; then
  echo "ERROR: Old service 'shortline' is active. Stop it before deploying the new service."
  exit 1
fi

# Systemd unit must exist before any replacement
if [[ ! -f /etc/systemd/system/shortline-new.service ]]; then
  echo "ERROR: shortline-new.service not installed. Run bootstrap once as root first."
  exit 1
fi

# Production .env must exist and be readable before any destructive step
if [[ ! -f "$APP_DIR/backend/.env" ]]; then
  echo "ERROR: $APP_DIR/backend/.env does not exist. Create it privately before deploying."
  exit 1
fi
if [[ ! -r "$APP_DIR/backend/.env" ]]; then
  echo "ERROR: $APP_DIR/backend/.env is not readable by the deploy user."
  exit 1
fi

mkdir -p "$BACKUP_ROOT"

# Preserve persistent data (logs live outside APP_DIR and are left untouched)
TMP_ENV=$(mktemp)
chmod 600 "$TMP_ENV"
cp -a "$APP_DIR/backend/.env" "$TMP_ENV"
chmod 600 "$TMP_ENV"
if [[ -d "$APP_DIR/backend/data" ]]; then
  TMP_DATA=$(mktemp -d)
  chmod 700 "$TMP_DATA"
  cp -a "$APP_DIR/backend/data" "$TMP_DATA/"
fi

# Backup existing tree. Fail hard. deploy owns these paths after bootstrap.
echo "Backing up existing $APP_DIR"
if ! cp -a "$APP_DIR" "$BACKUP_ROOT/shortline-new-$STAMP"; then
  echo "ERROR: Backup failed. Aborting. Existing directory left untouched."
  exit 1
fi
echo "Backup created: $BACKUP_ROOT/shortline-new-$STAMP"

# Staging parent must exist and be writable (created by bootstrap)
if [[ ! -d "$STAGING_PARENT" || ! -w "$STAGING_PARENT" ]]; then
  echo "ERROR: $STAGING_PARENT does not exist or is not writable. Re-run bootstrap as root."
  exit 1
fi

# Clone and build in staging on the same filesystem
if ! git clone --depth 1 https://github.com/abhishekmoore/shortline.git "$STAGING"; then
  echo "ERROR: Clone failed"
  exit 1
fi
cd "$STAGING"
git fetch --depth 1 origin "$DEPLOY_SHA"
git checkout "$DEPLOY_SHA"

cd "$STAGING/backend"
npm install
npm run build

cd "$STAGING/frontend"
npm install
npm run build

# Restore preserved data into staging
cp -a "$TMP_ENV" "$STAGING/backend/.env"
chmod 600 "$STAGING/backend/.env"
rm -f "$TMP_ENV"
TMP_ENV=""
if [[ -n "$TMP_DATA" ]]; then
  mkdir -p "$STAGING/backend"
  cp -a "$TMP_DATA/data" "$STAGING/backend/"
  rm -rf "$TMP_DATA"
  TMP_DATA=""
fi

# Recoverable swap: keep previous release until health check passes
PREVIOUS="$APP_DIR.previous-$STAMP"
if ! mv "$APP_DIR" "$PREVIOUS"; then
  echo "ERROR: Could not move current release aside. Aborting."
  exit 1
fi
if ! mv "$STAGING" "$APP_DIR"; then
  echo "ERROR: Could not move staging into place."
  mv "$PREVIOUS" "$APP_DIR" || echo "CRITICAL: Failed to restore previous release. Previous is at $PREVIOUS"
  exit 1
fi
# Staging path is now the live app; clear the variable so cleanup does not remove it
STAGING=""

# Restart and verify. Roll back on failure.
restart_ok=true
sudo /usr/bin/systemctl daemon-reload || restart_ok=false
sudo /usr/bin/systemctl enable shortline-new || restart_ok=false
sudo /usr/bin/systemctl restart shortline-new || restart_ok=false
sleep 4
if ! sudo /usr/bin/systemctl is-active --quiet shortline-new; then
  restart_ok=false
fi
if ! curl -fsS http://127.0.0.1:8080/health >/dev/null; then
  restart_ok=false
fi

if [[ "$restart_ok" != true ]]; then
  echo "ERROR: Service or health check failed. Attempting automatic rollback."
  if [[ -d "$PREVIOUS" ]]; then
    rm -rf "$APP_DIR"
    if mv "$PREVIOUS" "$APP_DIR"; then
      if sudo /usr/bin/systemctl restart shortline-new; then
        sleep 4
        if sudo /usr/bin/systemctl is-active --quiet shortline-new && curl -fsS http://127.0.0.1:8080/health >/dev/null; then
          echo "ROLLBACK SUCCESS: previous release restored and healthy at $APP_DIR"
        else
          echo "ROLLBACK FAILED: previous release restored at $APP_DIR but service or health check failed"
          echo "Previous release path: $APP_DIR"
          echo "Backup path: $BACKUP_ROOT/shortline-new-$STAMP"
        fi
      else
        echo "ROLLBACK FAILED: systemctl restart of previous release failed"
        echo "Previous release path: $APP_DIR"
        echo "Backup path: $BACKUP_ROOT/shortline-new-$STAMP"
      fi
    else
      echo "CRITICAL: Automatic rollback failed. Previous release remains at $PREVIOUS"
      echo "Backup remains at $BACKUP_ROOT/shortline-new-$STAMP"
    fi
  else
    echo "No previous release to restore. Backup remains at $BACKUP_ROOT/shortline-new-$STAMP"
  fi
  exit 1
fi

# Only remove previous release after health check passed
if [[ -d "$PREVIOUS" ]]; then
  rm -rf "$PREVIOUS"
fi

echo "Deployment complete. SHA=$DEPLOY_SHA"
echo "Trading is NOT activated. Owner must click START in the dashboard."
