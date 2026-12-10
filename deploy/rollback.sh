#!/usr/bin/env bash
# Rollback to the most recent verified backup.
# Preserves current .env and database. Does not activate trading.
# Never touches /opt/shortline. Never renames a direct child of /opt.
set -euo pipefail

BACKUP_ROOT="/opt/backups"
APP_DIR="/opt/shortline-new"
RELEASES="/opt/shortline-releases"
CURRENT="$RELEASES/current"
STAMP=$(date +%F-%H%M%S)

LATEST=$(ls -1dt "$BACKUP_ROOT"/shortline-new-* 2>/dev/null | head -1 || true)
if [[ -z "$LATEST" || ! -d "$LATEST" ]]; then
  echo "ERROR: No previous release found in $BACKUP_ROOT"
  exit 1
fi

if [[ ! -L "$APP_DIR" || ! -w "$RELEASES" ]]; then
  echo "ERROR: Expected $APP_DIR to be a symlink into $RELEASES. Re-run bootstrap as root."
  exit 1
fi

echo "Rolling back to $LATEST"

TMP_ENV=""
TMP_DATA=""
if [[ -f "$APP_DIR/backend/.env" ]]; then
  TMP_ENV=$(mktemp)
  chmod 600 "$TMP_ENV"
  cp -a "$APP_DIR/backend/.env" "$TMP_ENV"
  chmod 600 "$TMP_ENV"
fi
if [[ -d "$APP_DIR/backend/data" ]]; then
  TMP_DATA=$(mktemp -d)
  chmod 700 "$TMP_DATA"
  cp -a "$APP_DIR/backend/data" "$TMP_DATA/"
fi

ASIDE="$RELEASES/rollback-aside-$STAMP"
if [[ -d "$CURRENT" ]]; then
  mv "$CURRENT" "$ASIDE"
fi

if ! cp -a "$LATEST" "$CURRENT"; then
  echo "ERROR: Failed to restore backup"
  if [[ -d "$ASIDE" ]]; then
    mv "$ASIDE" "$CURRENT" || echo "CRITICAL: Could not restore current release. It remains at $ASIDE"
  fi
  exit 1
fi
rm -rf "$ASIDE"

if [[ -n "$TMP_ENV" ]]; then
  mkdir -p "$CURRENT/backend"
  cp -a "$TMP_ENV" "$CURRENT/backend/.env"
  chmod 600 "$CURRENT/backend/.env"
  rm -f "$TMP_ENV"
fi
if [[ -n "$TMP_DATA" ]]; then
  mkdir -p "$CURRENT/backend"
  cp -a "$TMP_DATA/data" "$CURRENT/backend/"
  rm -rf "$TMP_DATA"
fi

if [[ ! -f /etc/systemd/system/shortline-new.service ]]; then
  echo "ERROR: shortline-new.service missing"
  exit 1
fi

sudo /usr/bin/systemctl restart shortline-new
sleep 4
if ! sudo /usr/bin/systemctl is-active --quiet shortline-new; then
  echo "ERROR: shortline-new failed to start after rollback"
  exit 1
fi

if ! curl -fsS http://127.0.0.1:8080/health; then
  echo "ERROR: Health check failed after rollback"
  exit 1
fi

echo "Rollback complete. Trading remains owner-controlled."
