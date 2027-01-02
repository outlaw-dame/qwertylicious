#!/usr/bin/env bash
set -euo pipefail
mode="${QWERTY_START_MODE:-serve}"
[[ "$mode" == serve || "$mode" == setup ]] || { echo "Invalid QWERTY_START_MODE" >&2; exit 1; }
for d in originals cache exports certificates; do
  install -d -m 0700 -o emissary -g emissary "/data/$d"
done
install -d -m 0700 -o emissary -g emissary /run/qwerty
umask 077
# Generate and validate configuration before replacing the previous private file.
config_tmp="$(mktemp /run/qwerty/config.XXXXXX)"
if ! bash /usr/local/bin/qwerty-config > "$config_tmp"; then
  rm -f "$config_tmp"
  exit 1
fi
chmod 0600 "$config_tmp"
chown emissary:emissary "$config_tmp"
mv -f "$config_tmp" /run/qwerty/config.json
unset MONGO_APP_PASSWORD QWERTY_MASTER_KEY QWERTY_SMTP_PASSWORD QWERTY_SMTP_USERNAME
export EMISSARY_CONFIG=file:///run/qwerty/config.json
# Setup-only is a deliberate maintenance deployment, never a public service.
# The merged Emissary binary binds this listener to IPv4 loopback.
if [[ "$mode" == setup ]]; then
  echo "Private setup-only mode; normal HTTP listener disabled"
  exec gosu emissary /usr/local/bin/emissary --setup --port 18082
fi
# Keep the child supervised until its actual configured domain serves requests.
# A successful process start is not sufficient evidence of application readiness.
gosu emissary /usr/local/bin/emissary &
child=$!
cleanup() {
  kill -INT "$child" 2>/dev/null || true
  wait "$child" 2>/dev/null || true
}
trap cleanup EXIT
trap 'exit 0' TERM INT
deadline=$((SECONDS + 180))
delay=1
until gosu emissary bash /usr/local/bin/qwerty-health >/dev/null 2>&1; do
  kill -0 "$child" 2>/dev/null || { echo "Emissary exited before HTTP readiness" >&2; exit 1; }
  ((SECONDS < deadline)) || { echo "Configured Qwerty domain did not become ready" >&2; gosu emissary bash /usr/local/bin/qwerty-health || true; exit 1; }
  sleep "$delay"
  if ((delay < 8)); then delay=$((delay * 2)); fi
done
kill -0 "$child" 2>/dev/null || exit 1
echo "Qwerty hosted readiness passed: configured domain, sign-in, assets, unknown-host rejection"
# Preserve the actual application exit status without leaving a child behind.
set +e
wait "$child"
rc=$?
trap - EXIT
exit "$rc"
