#!/usr/bin/env bash
# Local, read-only application readiness. Never follows redirects or logs response bodies.
set -euo pipefail
: "${QWERTY_HOSTNAME:?}"
port="${PORT:-8080}"
[[ "$QWERTY_HOSTNAME" =~ ^[a-zA-Z0-9.-]+$ ]]
[[ "$port" =~ ^[0-9]{1,5}$ ]] && ((port > 0 && port <= 65535))
[[ "${QWERTY_START_MODE:-serve}" == serve ]]
base="http://127.0.0.1:$port"
# Loopback-only probe models TLS termination; it does not prove external TLS.
request=(curl --header "X-Forwarded-Proto: https" --noproxy '*' --silent --show-error --max-time 5 --header "Host: $QWERTY_HOSTNAME")
"${request[@]}" --fail "$base/nodeinfo/2.0" | jq -e '.version == "2.0" and (.software.name | type == "string") and (.software.name | length > 0)' >/dev/null
[[ "$("${request[@]}" --output /dev/null --write-out '%{http_code}' "$base/signin")" == 200 ]]
asset="$("${request[@]}" --fail "$base/.templates/qwerty-conversations/stylesheet")"
[[ "$asset" == *conv-item-snippet* ]]
unknown=qwerty-unconfigured.invalid
[[ "$QWERTY_HOSTNAME" != "$unknown" ]] || unknown=qwerty-other.invalid
[[ "$(curl --header "X-Forwarded-Proto: https" --noproxy '*' --silent --show-error --max-time 5 --header "Host: $unknown" --output /dev/null --write-out '%{http_code}' "$base/nodeinfo/2.0")" == 421 ]]
