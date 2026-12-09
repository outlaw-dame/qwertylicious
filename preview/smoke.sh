#!/usr/bin/env bash
set -euo pipefail
: "${PREVIEW_PASSWORD:?}"
base="${BASE_URL:-http://127.0.0.1:8080}"
for i in {1..45}; do
  if curl -fsS --max-time 2 "$base/healthz" | grep -qx ok; then break; fi
  sleep 2
done
curl -fsS --max-time 5 "$base/healthz" | grep -qx ok
for path in / /@me/conversations /onboarding/Onboarding.dc.html /css /entry; do
  test "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$base$path")" = 401
done
test "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -u preview:incorrect "$base/@me/conversations")" = 401
for path in / /@me/conversations '/@me/conversations?thread=c_bob' /onboarding/Onboarding.dc.html /onboarding/support.js /css /entry /episode /calendar; do
  curl -fsS --max-time 20 -u "preview:$PREVIEW_PASSWORD" "$base$path" -o /dev/null
done
node preview/stream-smoke.mjs
echo "Preview HTTP and SSE smoke passed"
