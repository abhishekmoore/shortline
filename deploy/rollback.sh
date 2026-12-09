#!/usr/bin/env bash
# Rollback to previous shortline-new backup.
# Preserves current .env and database. Does not activate trading.
set -euo pipefail

BACKUP_ROOT="/opt/backups"
APP_DIR="/opt/shortline-new"

LATEST=$(ls -1dt "$BACKUP_ROOT"/shortline-new-* 2>/dev/null | head -1 || true)
if [[ -z "$LATEST" ]]; then
  echo "No previous release found in $BACKUP_ROOT"
  exit 1
fi

echo "Rolling back to $LATEST"

# Preserve current secrets/data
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

rm -rf "$APP_DIR"
cp -a "$LATEST" "$APP_DIR"

if [[ -n "$TMP_ENV" ]]; then
  cp "$TMP_ENV" "$APP_DIR/backend/.env"
  chmod 600 "$APP_DIR/backend/.env"
  rm -f "$TMP_ENV"
fi
if [[ -n "$TMP_DATA" ]]; then
  cp -a "$TMP_DATA/data" "$APP_DIR/backend/" || true
  rm -rf "$TMP_DATA"
fi

sudo systemctl restart shortline-new
sleep 3
sudo systemctl is-active shortline-new
curl -fsS http://127.0.0.1:8080/health

echo "Rollback complete. Trading remains owner-controlled."
