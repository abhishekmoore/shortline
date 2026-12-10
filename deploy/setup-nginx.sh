#!/usr/bin/env bash
# Idempotent Nginx setup for SHORTLINE.
# Run as root. Does not start trading. Does not touch .env.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo bash deploy/setup-nginx.sh"
  exit 1
fi

if ! command -v nginx >/dev/null 2>&1; then
  apt-get update -y
  apt-get install -y nginx
fi

install -m 644 /opt/shortline-new/deploy/nginx-shortline.conf /etc/nginx/sites-available/shortline
ln -sfn /etc/nginx/sites-available/shortline /etc/nginx/sites-enabled/shortline
rm -f /etc/nginx/sites-enabled/default

nginx -t
systemctl enable nginx
systemctl reload nginx
echo "Nginx serving /opt/shortline-new/frontend/dist and proxying /admin and /health"
