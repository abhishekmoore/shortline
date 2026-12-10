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

mkdir -p /opt/shortline-new /opt/backups /opt/shortline-staging /var/log/shortline
chown -R deploy:deploy /opt/shortline-new /opt/backups /opt/shortline-staging /var/log/shortline
chmod 755 /opt/shortline-new /opt/backups /opt/shortline-staging /var/log/shortline

# Ubuntu 24.04 systemctl path is /usr/bin/systemctl
# Rules match the exact arguments used by deploy.sh and rollback.sh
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
echo "Create /opt/shortline-new/backend/.env privately before first start."
