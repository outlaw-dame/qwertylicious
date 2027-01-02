#!/usr/bin/env bash
set -euo pipefail
: "${MONGO_APP_PASSWORD:?}" "${MONGO_MEMBER_HOST:?}" "${QWERTY_MASTER_KEY:?}" "${QWERTY_HOSTNAME:?}" "${QWERTY_DOMAIN_ID:?}"
[[ "$MONGO_MEMBER_HOST" =~ ^[a-zA-Z0-9.-]+:27017$ ]]
[[ "$QWERTY_HOSTNAME" =~ ^[a-zA-Z0-9.-]+$ ]]
[[ "$QWERTY_DOMAIN_ID" =~ ^[a-f0-9]{24}$ ]]
[[ "$QWERTY_MASTER_KEY" =~ ^[a-f0-9]{64}$ ]]
[[ ${#MONGO_APP_PASSWORD} -ge 24 ]]
# The name shown for the site in the server's own setup pages. Staging keeps its old name when this is not set.
[[ "${QWERTY_LABEL:-Qwerty Staging}" =~ ^[A-Za-z0-9\ ._-]{1,64}$ ]]
# Outgoing mail (password resets, invitations). Optional: with no QWERTY_SMTP_HOST the server runs without mail. Part of a
# configuration is an error, so a missing value stops the deploy instead of failing at the first password reset.
# Always implicit TLS: Emissary's other setting sends the password unencrypted.
if [[ -n "${QWERTY_SMTP_HOST:-}" ]]; then
  : "${QWERTY_SMTP_USERNAME:?}" "${QWERTY_SMTP_PASSWORD:?}" "${QWERTY_MAIL_FROM:?}"
  [[ "$QWERTY_SMTP_HOST" =~ ^[a-zA-Z0-9.-]{1,255}$ ]] || { echo "Invalid QWERTY_SMTP_HOST" >&2; exit 1; }
  [[ "${QWERTY_SMTP_PORT:-465}" =~ ^[0-9]{1,5}$ ]] && ((10#${QWERTY_SMTP_PORT:-465} > 0 && 10#${QWERTY_SMTP_PORT:-465} <= 65535)) || { echo "Invalid QWERTY_SMTP_PORT" >&2; exit 1; }
  [[ "$QWERTY_MAIL_FROM" =~ ^[A-Za-z0-9._+-]+@[A-Za-z0-9.-]+$ ]] || { echo "Invalid QWERTY_MAIL_FROM: use a plain address" >&2; exit 1; }
  [[ ${#QWERTY_SMTP_USERNAME} -le 255 && ${#QWERTY_SMTP_PASSWORD} -le 255 ]] || { echo "QWERTY_SMTP_USERNAME or QWERTY_SMTP_PASSWORD is too long" >&2; exit 1; }
elif [[ -n "${QWERTY_SMTP_PORT:-}${QWERTY_SMTP_USERNAME:-}${QWERTY_SMTP_PASSWORD:-}${QWERTY_MAIL_FROM:-}" ]]; then
  echo "Mail settings are set without QWERTY_SMTP_HOST" >&2; exit 1
fi
mode="${QWERTY_START_MODE:-serve}"
[[ "$mode" == serve || "$mode" == setup ]] || { echo "Invalid QWERTY_START_MODE" >&2; exit 1; }
port="${PORT:-8080}"
[[ "$port" =~ ^[0-9]{1,5}$ ]] && ((port > 0 && port <= 65535))
for d in originals cache exports certificates; do
  install -d -m 0700 -o emissary -g emissary "/data/$d"
done
install -d -m 0700 -o emissary -g emissary /run/qwerty
umask 077
# jq reads secrets from its environment, not from command arguments.
jq -n --argjson port "$port" '
  ("mongodb://qwerty:" + (env.MONGO_APP_PASSWORD|@uri) + "@" + env.MONGO_MEMBER_HOST + "/?authSource=admin&replicaSet=rs0") as $uri |
  {domains:[{domainId:env.QWERTY_DOMAIN_ID,label:(env.QWERTY_LABEL // "Qwerty Staging"),hostname:env.QWERTY_HOSTNAME,connectString:$uri,databaseName:"qwerty-staging",createOwner:false,owner:{},masterKey:env.QWERTY_MASTER_KEY}
    + (if (env.QWERTY_SMTP_HOST // "") == "" then {} else {
        smtp:{hostname:env.QWERTY_SMTP_HOST,port:((env.QWERTY_SMTP_PORT // "") | if . == "" then 465 else tonumber end),username:env.QWERTY_SMTP_USERNAME,password:env.QWERTY_SMTP_PASSWORD,tls:true},
        owner:{displayName:(env.QWERTY_LABEL // "Qwerty Staging"),emailAddress:env.QWERTY_MAIL_FROM}
      } end)],
  templates:[{adapter:"EMBED",location:"templates"},{adapter:"FILE",location:"/opt/qwerty-packages"}],emails:[{adapter:"EMBED",location:"emails"}],
  attachmentOriginals:{adapter:"FILE",location:"/data/originals"},attachmentCache:{adapter:"FILE",location:"/data/cache"},exportCache:{adapter:"FILE",location:"/data/exports"},certificates:{adapter:"FILE",location:"/data/certificates"},
  activityPubCache:{connectString:$uri,database:"activitystream"},httpPort:$port,httpsPort:0,hotReloadTemplates:false,debugLevel:"Info",allowPrivateIPs:false,trustForwardedHost:false,clientIpStrategy:"REMOTE-ADDR",loggers:[{type:"console"}]}
' > /run/qwerty/config.json
chown emissary:emissary /run/qwerty/config.json
unset MONGO_APP_PASSWORD QWERTY_MASTER_KEY QWERTY_SMTP_PASSWORD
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
