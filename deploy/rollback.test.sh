#!/usr/bin/env bash
set -euo pipefail
root="$(mktemp -d)"
mkdir -p "$root/releases/old" "$root/releases/new"
ln -s "$root/releases/old" "$root/app"
previous="$(readlink -f "$root/app")"
ln -sfn "$root/releases/new" "$root/app"
health="fail"
if [[ "$health" != "ok" ]]; then
  ln -sfn "$previous" "$root/app"
fi
test "$(readlink -f "$root/app")" = "$previous"
echo ROLLBACK_OK
