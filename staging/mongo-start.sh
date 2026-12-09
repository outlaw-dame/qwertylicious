#!/usr/bin/env bash
set -euo pipefail
: "${MONGO_INITDB_ROOT_USERNAME:?}" "${MONGO_INITDB_ROOT_PASSWORD:?}" "${MONGO_APP_PASSWORD:?}" "${MONGO_REPLICA_KEY:?}" "${MONGO_MEMBER_HOST:?}"
[[ "$MONGO_REPLICA_KEY" =~ ^[A-Za-z0-9+/=]{32,1024}$ ]]
[[ "$MONGO_MEMBER_HOST" =~ ^[a-zA-Z0-9.-]+:27017$ ]]
[[ ${#MONGO_APP_PASSWORD} -ge 24 && ${#MONGO_INITDB_ROOT_PASSWORD} -ge 24 ]]
install -d -m 0700 -o mongodb -g mongodb /run/qwerty
printf '%s\n' "$MONGO_REPLICA_KEY" > /run/qwerty/keyfile
chown mongodb:mongodb /run/qwerty/keyfile
chmod 0400 /run/qwerty/keyfile
unset MONGO_REPLICA_KEY
docker-entrypoint.sh mongod --replSet rs0 --keyFile /run/qwerty/keyfile --bind_ip_all --ipv6 &
child=$!
cleanup() { kill -TERM "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; }
trap cleanup EXIT
trap 'exit 0' TERM INT
# The official entrypoint temporarily starts a non-replica mongod for root setup.
# Wait for the final process to advertise rs0 or report NotYetInitialized.
for i in {1..90}; do
  kill -0 "$child" || exit 1
  if mongosh --host 127.0.0.1 --quiet --eval 'const h=db.hello(); if(h.setName!=="rs0" && !h.isreplicaset) quit(1)' >/dev/null 2>&1; then break; fi
  sleep 2
done
mongosh --host 127.0.0.1 --quiet /usr/local/share/qwerty/mongo-init.js
wait "$child"
