#!/usr/bin/env bash
# Production deployment for SHORTLINE.
# Never starts trading. Never overwrites .env or database.
# Never touches /opt/shortline.
# Never renames a direct child of /opt (deploy cannot write there).
set -euo pipefail

DEPLOY_SHA="${DEPLOY_SHA:-}"
APP_DIR="/opt/shortline-new"
RELEASES="/opt/shortline-releases"
CURRENT="$RELEASES/current"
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

if [[ ! "$DEPLOY_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "ERROR: DEPLOY_SHA must be exactly 40 hexadecimal characters"
  exit 1
fi

echo "Deploying SHA: $DEPLOY_SHA"

if systemctl is-active --quiet shortline 2>/dev/null; then
  echo "ERROR: Old service 'shortline' is active. Stop it before deploying the new service."
  exit 1
fi

if [[ ! -f /etc/systemd/system/shortline-new.service ]]; then
  echo "ERROR: shortline-new.service not installed. Run bootstrap once as root first."
  exit 1
fi

# Require the symlink layout so the swap stays inside a deploy-owned directory.
if [[ ! -L "$APP_DIR" || ! -d "$RELEASES" || ! -w "$RELEASES" ]]; then
  echo "ERROR: Expected $APP_DIR to be a symlink into $RELEASES. Re-run bootstrap as root."
  exit 1
fi

if [[ ! -f "$APP_DIR/backend/.env" ]]; then
  echo "ERROR: $APP_DIR/backend/.env does not exist. Create it privately before deploying."
  exit 1
fi
if [[ ! -r "$APP_DIR/backend/.env" ]]; then
  echo "ERROR: $APP_DIR/backend/.env is not readable by the deploy user."
  exit 1
fi

mkdir -p "$BACKUP_ROOT"

TMP_ENV=$(mktemp)
chmod 600 "$TMP_ENV"
cp -a "$APP_DIR/backend/.env" "$TMP_ENV"
chmod 600 "$TMP_ENV"
TMP_DATA=""
if [[ -d "$APP_DIR/backend/data" ]]; then
  TMP_DATA=$(mktemp -d)
  chmod 700 "$TMP_DATA"
  cp -a "$APP_DIR/backend/data" "$TMP_DATA/"
fi

echo "Backing up existing $APP_DIR"
if ! cp -a "$CURRENT" "$BACKUP_ROOT/shortline-new-$STAMP"; then
  echo "ERROR: Backup failed. Aborting. Existing directory left untouched."
  exit 1
fi
echo "Backup created: $BACKUP_ROOT/shortline-new-$STAMP"

if [[ ! -d "$STAGING_PARENT" || ! -w "$STAGING_PARENT" ]]; then
  echo "ERROR: $STAGING_PARENT does not exist or is not writable. Re-run bootstrap as root."
  exit 1
fi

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

# Swap inside the deploy-owned releases directory. Do not rename /opt/shortline-new.
PREVIOUS="$RELEASES/previous-$STAMP"
if [[ -d "$CURRENT" ]]; then
  if ! mv "$CURRENT" "$PREVIOUS"; then
    echo "ERROR: Could not move current release aside. Aborting."
    exit 1
  fi
fi
if ! mv "$STAGING" "$CURRENT"; then
  echo "ERROR: Could not move staging into place."
  if [[ -d "$PREVIOUS" ]]; then
    mv "$PREVIOUS" "$CURRENT" || echo "CRITICAL: Failed to restore previous release. Previous is at $PREVIOUS"
  fi
  exit 1
fi
STAGING=""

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
    rm -rf "$CURRENT"
    if mv "$PREVIOUS" "$CURRENT"; then
      if sudo /usr/bin/systemctl restart shortline-new; then
        sleep 4
        if sudo /usr/bin/systemctl is-active --quiet shortline-new && curl -fsS http://127.0.0.1:8080/health >/dev/null; then
          echo "ROLLBACK SUCCESS: previous release restored and healthy at $APP_DIR"
        else
          echo "ROLLBACK FAILED: previous release restored at $CURRENT but service or health check failed"
          echo "Previous release path: $CURRENT"
          echo "Backup path: $BACKUP_ROOT/shortline-new-$STAMP"
        fi
      else
        echo "ROLLBACK FAILED: systemctl restart of previous release failed"
        echo "Previous release path: $CURRENT"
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

if [[ -d "$PREVIOUS" ]]; then
  rm -rf "$PREVIOUS"
fi

echo "Deployment complete. SHA=$DEPLOY_SHA"
echo "Trading is NOT activated. Owner must click START in the dashboard."
