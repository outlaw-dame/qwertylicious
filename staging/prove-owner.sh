#!/usr/bin/env bash
set -euo pipefail
root="$(pwd)"
tmp="$(mktemp -d)"
mongo="qwerty-integration-mongo"
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  docker rm -f "$mongo" >/dev/null 2>&1 || true
  rm -rf "$tmp"
}
trap cleanup EXIT
# Disposable runner only: never publish the database or configure real data.
docker run -d --name "$mongo" -p 127.0.0.1:27017:27017 mongo:8.0 --replSet rs0 --bind_ip_all >/dev/null
for i in {1..40}; do
  if docker exec "$mongo" mongosh --quiet --eval 'db.adminCommand({ping:1}).ok' 2>/dev/null | grep -qx 1; then break; fi
  sleep 2
done
docker exec "$mongo" mongosh --quiet --eval 'rs.initiate({_id:"rs0",members:[{_id:0,host:"localhost:27017"}]})'
for i in {1..40}; do
  if docker exec "$mongo" mongosh --quiet --eval 'db.hello().isWritablePrimary' 2>/dev/null | grep -qx true; then break; fi
  sleep 2
done
docker exec "$mongo" mongosh --quiet --eval 'if(!db.hello().isWritablePrimary) quit(1)'
docker exec "$mongo" mongosh --quiet --eval 'const s=db.getMongo().startSession(); s.startTransaction(); s.getDatabase("proof").check.insertOne({proof:true}); s.commitTransaction(); if(!db.getSiblingDB("proof").check.findOne({proof:true})) quit(1); s.endSession();'
mkdir -p "$tmp"/{originals,cache,exports,certificates}
export ROOT="$root" PROOF_TMP="$tmp"
python3 - <<'PY'
import json, os, pathlib, secrets
root=pathlib.Path(os.environ["ROOT"])
tmp=pathlib.Path(os.environ["PROOF_TMP"])
cfg=json.loads((root/"emissary/.docker/demo.json").read_text())
uri="mongodb://127.0.0.1:27017/?replicaSet=rs0"
cfg["domains"][0].update(hostname="localhost",connectString=uri,databaseName="qwerty-integration",masterKey=secrets.token_hex(32))
cfg["templates"].append({"adapter":"FILE","location":str(root)})
cfg["activityPubCache"]["connectString"]=uri
for key,folder in [("attachmentOriginals","originals"),("attachmentCache","cache"),("exportCache","exports"),("certificates","certificates")]:
    cfg[key]={"adapter":"FILE","location":str(tmp/folder)}
cfg.update(httpPort=18080,httpsPort=0,hotReloadTemplates=False,debugLevel="Info",allowPrivateIPs=False,trustForwardedHost=False)
p=tmp/"config.json"
p.write_text(json.dumps(cfg))
p.chmod(0o600)
PY
# The setup binary is the CI-qualified security candidate, pending independent review.
# Run setup solely on the runner's loopback interface; use a synthetic password.
export OWNER_PROOF_PASSWORD="$(openssl rand -hex 24)"
domain="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["domains"][0]["domainId"])' "$tmp/config.json")"
setup=http://localhost:18082
EMISSARY_CONFIG="file://$tmp/config.json" "${RUNNER_TEMP}/emissary" --setup --port 18082 >"$tmp/setup.log" 2>&1 &
pid=$!
for i in {1..60}; do
  kill -0 "$pid" || exit 1
  if curl -fsS --max-time 2 "$setup/" -o "$tmp/setup.html"; then break; fi
  sleep 2
done
curl -fsS --max-time 5 "$setup/" -o "$tmp/setup.html"
# A forged localhost Host from a non-loopback interface cannot reach the listener.
python3 - <<'PY'
import socket
s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)
s.connect(("192.0.2.1",9))
ip=s.getsockname()[0]
s.close()
assert not ip.startswith("127.")
try:
    c=socket.create_connection((ip,18082),timeout=2)
except OSError:
    pass
else:
    c.close()
    raise AssertionError("setup listener reachable on non-loopback interface")
PY
[[ "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -H 'X-Forwarded-For: 127.0.0.1' "$setup/")" == 404 ]]
python3 - <<'PY' > "$tmp/owner-form"
import os,urllib.parse
print(urllib.parse.urlencode({"displayName":"Proof Owner","username":"proof-owner","emailAddress":"proof-owner@example.invalid","password":os.environ["OWNER_PROOF_PASSWORD"]}),end="")
PY
chmod 600 "$tmp/owner-form"
curl -fsS --max-time 20 -H 'HX-Request: true' -H "Origin: $setup" -H 'Content-Type: application/x-www-form-urlencoded' --data-binary "@$tmp/owner-form" "$setup/domains/$domain/users" -o "$tmp/owner-result"
kill -INT "$pid"; wait "$pid"; pid=""
EMISSARY_CONFIG="file://$tmp/config.json" "${RUNNER_TEMP}/emissary" >"$tmp/server.log" 2>&1 &
pid=$!
base=http://localhost:18080
for i in {1..60}; do
  if ! kill -0 "$pid" 2>/dev/null; then echo "Emissary exited during initialization"; exit 1; fi
  if curl -fsS --max-time 2 "$base/nodeinfo/2.0" -o "$tmp/nodeinfo"; then break; fi
  sleep 2
done
curl -fsS --max-time 10 "$base/nodeinfo/2.0" -o "$tmp/nodeinfo"
python3 - "$tmp/nodeinfo" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]))
assert d["version"] == "2.0" and d["software"]["name"], d
PY
curl -fsS --max-time 10 "$base/.templates/qwerty-conversations/stylesheet" -o "$tmp/conversations.css"
grep -q 'conv-item-snippet' "$tmp/conversations.css"
curl -fsS --max-time 10 "$base/.themes/qwerty-theme/streams" -o "$tmp/streams.js"
grep -q 'qwertyStreams' "$tmp/streams.js"
curl -fsS --max-time 10 "$base/signin" -o "$tmp/signin.html"
test -s "$tmp/signin.html"
# Do not accept a sign-in page or a redirect as evidence of authentication.
python3 - <<'PY' > "$tmp/signin-form"
import os,urllib.parse
print(urllib.parse.urlencode({"username":"proof-owner","password":os.environ["OWNER_PROOF_PASSWORD"]}),end="")
PY
chmod 600 "$tmp/signin-form"
[[ "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -H "Origin: $base" -H 'HX-Request: true' --data 'username=proof-owner&password=incorrect-password' "$base/signin")" != 204 ]]
[[ "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -H "Origin: $base" -H 'HX-Request: true' -H 'Content-Type: application/x-www-form-urlencoded' --data-binary "@$tmp/signin-form" -c "$tmp/cookies" "$base/signin?next=/startup")" == 204 ]]
curl -fsS --max-time 10 -b "$tmp/cookies" "$base/startup" -o "$tmp/startup.html"
grep -qi 'startup' "$tmp/startup.html"
# An anonymous request must not reach the owner-only startup page.
[[ "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$base/startup")" != 200 ]]
echo "Private setup listener, owner provisioning, invalid login rejection and owner-only startup passed"
echo "Real Emissary boot, transactional MongoDB and Qwerty asset loading passed"
