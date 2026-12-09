#!/usr/bin/env bash
set -euo pipefail
: "${MONGO_APP_PASSWORD:?}" "${MONGO_MEMBER_HOST:?}" "${QWERTY_MASTER_KEY:?}" "${QWERTY_HOSTNAME:?}" "${QWERTY_DOMAIN_ID:?}"
[[ "$MONGO_MEMBER_HOST" =~ ^[a-zA-Z0-9.-]+:27017$ ]]
[[ "$QWERTY_HOSTNAME" =~ ^[a-zA-Z0-9.-]+$ ]]
[[ "$QWERTY_DOMAIN_ID" =~ ^[a-f0-9]{24}$ ]]
[[ "$QWERTY_MASTER_KEY" =~ ^[a-f0-9]{64}$ ]]
[[ ${#MONGO_APP_PASSWORD} -ge 24 ]]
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
  {domains:[{domainId:env.QWERTY_DOMAIN_ID,label:"Qwerty Staging",hostname:env.QWERTY_HOSTNAME,connectString:$uri,databaseName:"qwerty-staging",createOwner:true,owner:{displayName:"Staging Owner",username:"staging-owner"},masterKey:env.QWERTY_MASTER_KEY}],
  templates:[{adapter:"EMBED",location:"templates"},{adapter:"FILE",location:"/opt/qwerty-packages"}],
  attachmentOriginals:{adapter:"FILE",location:"/data/originals"},attachmentCache:{adapter:"FILE",location:"/data/cache"},exportCache:{adapter:"FILE",location:"/data/exports"},certificates:{adapter:"FILE",location:"/data/certificates"},
  activityPubCache:{connectString:$uri,database:"activitystream"},httpPort:$port,httpsPort:0,hotReloadTemplates:false,debugLevel:"Info",allowPrivateIPs:false,trustForwardedHost:false,clientIpStrategy:"REMOTE-ADDR",loggers:[{type:"console"}]}
' > /run/qwerty/config.json
chown emissary:emissary /run/qwerty/config.json
unset MONGO_APP_PASSWORD QWERTY_MASTER_KEY
export EMISSARY_CONFIG=file:///run/qwerty/config.json
exec gosu emissary /usr/local/bin/emissary
