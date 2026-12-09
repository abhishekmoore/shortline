#!/usr/bin/env bash
# Idempotent bootstrap for SHORTLINE deployment user.
# Run once as root (or with sudo) on the VPS.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Bootstrap must be run as root. Example: sudo bash deploy/bootstrap.sh"
  exit 1
fi

if ! id deploy &>/dev/null; then
  echo "User 'deploy' does not exist. Create it first."
  exit 1
fi

# Directories
mkdir -p /opt/shortline-new /opt/backups /var/log/shortline
chown -R deploy:deploy /opt/shortline-new /opt/backups /var/log/shortline
chmod 755 /opt/shortline-new /opt/backups /var/log/shortline

# Limited sudo for deploy (service control only)
SUDOERS="/etc/sudoers.d/shortline-deploy"
cat > "$SUDOERS" <<'EOF'
deploy ALL=(root) NOPASSWD: /bin/systemctl restart shortline-new, /bin/systemctl status shortline-new, /bin/systemctl is-active shortline-new, /bin/systemctl enable shortline-new, /bin/systemctl daemon-reload
EOF
chmod 440 "$SUDOERS"

# systemd unit (does not start the service)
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
