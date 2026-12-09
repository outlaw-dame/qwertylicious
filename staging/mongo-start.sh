#!/usr/bin/env bash
set -euo pipefail
: "${MONGO_INITDB_ROOT_USERNAME:?}" "${MONGO_INITDB_ROOT_PASSWORD:?}" "${MONGO_APP_PASSWORD:?}" "${MONGO_REPLICA_KEY:?}" "${MONGO_MEMBER_HOST:?}"
[[ "$MONGO_REPLICA_KEY" =~ ^[A-Za-z0-9+/=]{32,1024}$ ]]
[[ "$MONGO_MEMBER_HOST" =~ ^[a-zA-Z0-9.-]+:27017$ ]]
[[ ${#MONGO_APP_PASSWORD} -ge 24 && ${#MONGO_INITDB_ROOT_PASSWORD} -ge 24 ]]
install -d -m 0700 -o mongodb -g mongodb /run/qwerty
install -d -o mongodb -g mongodb /data/db /data/configdb
printf '%s\n' "$MONGO_REPLICA_KEY" > /run/qwerty/keyfile
chown mongodb:mongodb /run/qwerty/keyfile
chmod 0400 /run/qwerty/keyfile
unset MONGO_REPLICA_KEY
# Start authenticated from the first instruction. No temporary unauthenticated listener.
env -u MONGO_INITDB_ROOT_PASSWORD -u MONGO_APP_PASSWORD gosu mongodb mongod --replSet rs0 --keyFile /run/qwerty/keyfile --bind_ip_all --ipv6 &
child=$!
cleanup() { kill -TERM "$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; }
trap cleanup EXIT
trap 'exit 0' TERM INT
local_uri='mongodb://127.0.0.1:27017/admin?directConnection=true&serverSelectionTimeoutMS=2000'
rm -f /run/qwerty/ready
ready=0
for i in {1..90}; do
  kill -0 "$child" || { echo "mongod exited before bootstrap"; exit 1; }
  # hello is available before replica initialization; ping can require a usable topology.
  if mongosh --nodb --norc --quiet --eval 'const c=new Mongo("mongodb://127.0.0.1:27017/admin?directConnection=true&serverSelectionTimeoutMS=2000"); const h=c.getDB("admin").hello(); if(h.ok !== 1) quit(1)' >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
[[ "$ready" == 1 ]] || { echo "mongod bootstrap listener timed out"; exit 1; }
echo "MongoDB listener ready; initializing replica and users"
mongosh --nodb --norc --quiet /usr/local/share/qwerty/mongo-init.js
touch /run/qwerty/ready
wait "$child"
