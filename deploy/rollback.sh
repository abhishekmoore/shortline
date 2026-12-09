#!/usr/bin/env bash
# Rollback to the most recent verified backup.
# Preserves current .env and database. Does not activate trading.
# Never touches /opt/shortline.
set -euo pipefail

BACKUP_ROOT="/opt/backups"
APP_DIR="/opt/shortline-new"

LATEST=$(ls -1dt "$BACKUP_ROOT"/shortline-new-* 2>/dev/null | head -1 || true)
if [[ -z "$LATEST" || ! -d "$LATEST" ]]; then
  echo "ERROR: No previous release found in $BACKUP_ROOT"
  exit 1
fi

echo "Rolling back to $LATEST"

# Preserve current secrets and data
TMP_ENV=""
TMP_DATA=""
if [[ -f "$APP_DIR/backend/.env" ]]; then
  TMP_ENV=$(mktemp)
  cp -a "$APP_DIR/backend/.env" "$TMP_ENV"
fi
if [[ -d "$APP_DIR/backend/data" ]]; then
  TMP_DATA=$(mktemp -d)
  cp -a "$APP_DIR/backend/data" "$TMP_DATA/"
fi

# Replace only after backup is confirmed to exist
rm -rf "$APP_DIR"
cp -a "$LATEST" "$APP_DIR"

if [[ -n "$TMP_ENV" ]]; then
  cp -a "$TMP_ENV" "$APP_DIR/backend/.env"
  chmod 600 "$APP_DIR/backend/.env"
  rm -f "$TMP_ENV"
fi
if [[ -n "$TMP_DATA" ]]; then
  cp -a "$TMP_DATA/data" "$APP_DIR/backend/"
  rm -rf "$TMP_DATA"
fi

sudo chown -R deploy:deploy "$APP_DIR" || true

if [[ ! -f /etc/systemd/system/shortline-new.service ]]; then
  echo "ERROR: shortline-new.service missing"
  exit 1
fi

sudo systemctl restart shortline-new
sleep 4
if ! sudo systemctl is-active --quiet shortline-new; then
  echo "ERROR: shortline-new failed to start after rollback"
  exit 1
fi

if ! curl -fsS http://127.0.0.1:8080/health; then
  echo "ERROR: Health check failed after rollback"
  exit 1
fi

echo "Rollback complete. Trading remains owner-controlled."
