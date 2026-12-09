#!/usr/bin/env bash
set -euo pipefail
if [[ ${#PREVIEW_PASSWORD} -lt 24 ]]; then
  echo "PREVIEW_PASSWORD must contain at least 24 characters" >&2
  exit 1
fi
export PREVIEW_PASSWORD_HASH="$(caddy hash-password --plaintext "$PREVIEW_PASSWORD")"
unset PREVIEW_PASSWORD
caddy validate --config /opt/qwertylicious/preview/Caddyfile --adapter caddyfile
node /opt/qwertylicious/tests/playwright/server.mjs 8777 &
fixture=$!
caddy run --config /opt/qwertylicious/preview/Caddyfile --adapter caddyfile &
proxy=$!
cleanup() { kill "$fixture" "$proxy" 2>/dev/null || true; wait "$fixture" "$proxy" 2>/dev/null || true; }
trap cleanup EXIT
trap 'exit 0' TERM INT
wait -n "$fixture" "$proxy"
exit 1
