#!/usr/bin/env bash
# Idempotent bootstrap for SHORTLINE deployment user.
# Run once as root. Never started by the workflow.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Bootstrap must be run as root. Example: sudo bash /tmp/bootstrap.sh"
  exit 1
fi

if ! id deploy &>/dev/null; then
  echo "User 'deploy' does not exist. Create it first."
  exit 1
fi

mkdir -p /opt/shortline-releases /opt/backups /opt/shortline-staging /var/log/shortline
chown deploy:deploy /opt/shortline-releases /opt/backups /opt/shortline-staging /var/log/shortline
chmod 755 /opt/shortline-releases /opt/backups /opt/shortline-staging /var/log/shortline

# Migrate an existing real directory into the releases layout.
# /opt/shortline-new becomes a symlink so deploy can swap releases without writing to /opt.
if [[ -d /opt/shortline-new && ! -L /opt/shortline-new ]]; then
  mkdir -p /opt/shortline-releases/current
  shopt -s dotglob nullglob
  if [[ -n "$(ls -A /opt/shortline-new 2>/dev/null || true)" ]]; then
    mv /opt/shortline-new/* /opt/shortline-releases/current/
  fi
  shopt -u dotglob nullglob
  rmdir /opt/shortline-new || rm -rf /opt/shortline-new
fi

if [[ ! -e /opt/shortline-new ]]; then
  mkdir -p /opt/shortline-releases/current
  ln -s /opt/shortline-releases/current /opt/shortline-new
fi

chown -R deploy:deploy /opt/shortline-releases
# Do not recursively chmod secrets. Keep .env restrictive if present.
if [[ -f /opt/shortline-new/backend/.env ]]; then
  chown deploy:deploy /opt/shortline-new/backend/.env
  chmod 600 /opt/shortline-new/backend/.env
fi

# Ubuntu 24.04 systemctl path is /usr/bin/systemctl
SUDOERS="/etc/sudoers.d/shortline-deploy"
cat > "$SUDOERS" <<'EOF'
deploy ALL=(root) NOPASSWD: /usr/bin/systemctl daemon-reload, /usr/bin/systemctl enable shortline-new, /usr/bin/systemctl restart shortline-new, /usr/bin/systemctl is-active --quiet shortline-new, /usr/bin/systemctl status shortline-new
EOF
chmod 440 "$SUDOERS"

cat > /etc/systemd/system/shortline-new.service <<'EOF'
[Unit]
Description=SHORTLINE Live Trading System (new)
After=network.target

[Service]
Type=simple
User=deploy
WorkingDirectory=/opt/shortline-new/backend
EnvironmentFile=/opt/shortline-new/backend/.env
ExecStart=/usr/bin/node dist/server.js
Restart=always
RestartSec=5
StandardOutput=append:/var/log/shortline/app.log
StandardError=append:/var/log/shortline/error.log

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
echo "Bootstrap complete. Unit installed but not started."
echo "/opt/shortline-new -> /opt/shortline-releases/current"
echo "Create /opt/shortline-new/backend/.env privately before first start."
if [[ -x /opt/shortline-new/deploy/setup-nginx.sh ]]; then
  bash /opt/shortline-new/deploy/setup-nginx.sh || echo "Nginx setup skipped or failed; run deploy/setup-nginx.sh manually"
fi
