#!/usr/bin/env bash
# Emit the native configuration to a caller-owned private file; never log it.
set -euo pipefail
: "${MONGO_APP_PASSWORD:?}" "${MONGO_MEMBER_HOST:?}" "${QWERTY_MASTER_KEY:?}" "${QWERTY_HOSTNAME:?}" "${QWERTY_DOMAIN_ID:?}"
[[ "$MONGO_MEMBER_HOST" =~ ^[a-zA-Z0-9.-]+:27017$ ]]
[[ "$QWERTY_HOSTNAME" =~ ^[a-zA-Z0-9.-]+$ ]]
[[ "$QWERTY_DOMAIN_ID" =~ ^[a-f0-9]{24}$ ]]
[[ "$QWERTY_MASTER_KEY" =~ ^[a-f0-9]{64}$ ]]
[[ ${#MONGO_APP_PASSWORD} -ge 24 ]]
label="${QWERTY_LABEL:-Qwerty Staging}"
[[ "$label" =~ ^[A-Za-z0-9\ ._-]{1,64}$ && "$label" =~ [A-Za-z0-9] ]] || { echo "Invalid site label" >&2; exit 1; }
port="${PORT:-8080}"
if [[ ! "$port" =~ ^[1-9][0-9]{0,4}$ ]] || ((port > 65535)); then
  echo "Invalid application port" >&2
  exit 1
fi
smtp_enabled=false
smtp_fields=(QWERTY_SMTP_HOSTNAME QWERTY_SMTP_PORT QWERTY_SMTP_USERNAME QWERTY_SMTP_PASSWORD QWERTY_SMTP_FROM)
configured=0
for key in "${smtp_fields[@]}"; do
  if [[ -n "${!key:-}" ]]; then configured=$((configured + 1)); fi
done
if ((configured != 0)); then
  if ((configured != ${#smtp_fields[@]})); then
    echo "Incomplete hosted SMTP configuration" >&2
    exit 1
  fi
  # The pinned backend supports implicit TLS, not STARTTLS. No plaintext option.
  dns='^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$'
  sender='^[A-Za-z0-9._%+-]+@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$'
  if [[ ! "$QWERTY_SMTP_HOSTNAME" =~ $dns || ${#QWERTY_SMTP_HOSTNAME} -gt 253 ||
        ! "$QWERTY_SMTP_PORT" =~ ^[1-9][0-9]{0,4}$ ||
        ! "$QWERTY_SMTP_FROM" =~ $sender || ${#QWERTY_SMTP_FROM} -gt 254 ]]; then
    echo "Invalid hosted SMTP endpoint or sender" >&2
    exit 1
  fi
  if ((QWERTY_SMTP_PORT > 65535)) ||
     [[ "$QWERTY_SMTP_USERNAME" == *$'\r'* || "$QWERTY_SMTP_USERNAME" == *$'\n'* ||
        "$QWERTY_SMTP_PASSWORD" == *$'\r'* || "$QWERTY_SMTP_PASSWORD" == *$'\n'* ]]; then
    echo "Invalid hosted SMTP credentials or port" >&2
    exit 1
  fi
  smtp_enabled=true
fi
# jq reads secrets from its environment, not from command arguments.
jq -n --arg siteName "$label" --argjson port "$port" --argjson smtp "$smtp_enabled" '
  ("mongodb://qwerty:" + (env.MONGO_APP_PASSWORD|@uri) + "@" + env.MONGO_MEMBER_HOST + "/?authSource=admin&replicaSet=rs0") as $uri |
  {domains:[{domainId:env.QWERTY_DOMAIN_ID,label:$siteName,hostname:env.QWERTY_HOSTNAME,connectString:$uri,databaseName:"qwerty-staging",createOwner:false,owner:{},masterKey:env.QWERTY_MASTER_KEY}],
  templates:[{adapter:"EMBED",location:"templates"},{adapter:"FILE",location:"/opt/qwerty-packages"}],emails:[{adapter:"EMBED",location:"emails"}],
  attachmentOriginals:{adapter:"FILE",location:"/data/originals"},attachmentCache:{adapter:"FILE",location:"/data/cache"},exportCache:{adapter:"FILE",location:"/data/exports"},certificates:{adapter:"FILE",location:"/data/certificates"},
  activityPubCache:{connectString:$uri,database:"activitystream"},httpPort:$port,httpsPort:0,hotReloadTemplates:false,debugLevel:"Info",allowPrivateIPs:false,trustForwardedHost:false,clientIpStrategy:"REMOTE-ADDR",loggers:[{type:"console"}]}
  | if $smtp then
      .domains[0].smtp = {hostname:env.QWERTY_SMTP_HOSTNAME,port:(env.QWERTY_SMTP_PORT|tonumber),username:env.QWERTY_SMTP_USERNAME,password:env.QWERTY_SMTP_PASSWORD,tls:true}
      | .domains[0].owner = {displayName:$siteName,emailAddress:env.QWERTY_SMTP_FROM}
    else . end
'
