#!/usr/bin/env bash
set -euo pipefail
root="$(pwd)"
tmp="$(mktemp -d)"
mongo="qwerty-integration-mongo"
pid=""
smtp_pid=""
cleanup() {
  rc=$?
  trap - EXIT
  if ((rc != 0)); then
    python3 staging/redact-proof.py "$tmp" || true
  fi
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  if [[ -n "$smtp_pid" ]]; then kill "$smtp_pid" 2>/dev/null || true; wait "$smtp_pid" 2>/dev/null || true; fi
  docker rm -f "$mongo" >/dev/null 2>&1 || true
  rm -rf "$tmp"
  exit "$rc"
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
if os.environ.get("QWERTY_PROVE_OWNER") == "1":
    cfg["domains"][0]["createOwner"] = False
    cfg["domains"][0]["owner"] = {}
cfg["templates"].append({"adapter":"FILE","location":str(root)})
cfg["activityPubCache"]["connectString"]=uri
for key,folder in [("attachmentOriginals","originals"),("attachmentCache","cache"),("exportCache","exports"),("certificates","certificates")]:
    cfg[key]={"adapter":"FILE","location":str(tmp/folder)}
cfg.update(httpPort=18080,httpsPort=0,hotReloadTemplates=False,debugLevel="Info",allowPrivateIPs=False,trustForwardedHost=False)
p=tmp/"config.json"
p.write_text(json.dumps(cfg))
p.chmod(0o600)
PY
if [[ "${QWERTY_PROVE_OWNER:-0}" == 1 ]]; then
  source staging/prove-owner.sh
  prove_private_owner
  if [[ "${QWERTY_PROVE_REGISTRATION:-0}" == 1 ]]; then
    source staging/prove-registration-mail.sh
    start_registration_mail_fixture
  fi
fi
base=http://localhost:18080
# Reuse precisely the same readiness checks for each process on the disposable database.
start_proof_backend() {
  EMISSARY_CONFIG="file://$tmp/config.json" "${RUNNER_TEMP}/emissary" >>"$tmp/server.log" 2>&1 &
  pid=$!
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
}

restart_proof_backend() {
  kill -0 "$pid"
  kill -INT "$pid"
  for i in {1..60}; do
    if ! kill -0 "$pid" 2>/dev/null; then break; fi
    sleep 0.25
  done
  if kill -0 "$pid" 2>/dev/null; then
    echo "Disposable native process did not stop within 15 seconds" >&2
    return 1
  fi
  wait "$pid"
  pid=""
  start_proof_backend
}

start_proof_backend
curl -fsS --max-time 10 "$base/.templates/qwerty-conversations/stylesheet" -o "$tmp/conversations.css"
grep -q 'conv-item-snippet' "$tmp/conversations.css"
curl -fsS --max-time 10 "$base/.themes/qwerty-theme/streams" -o "$tmp/streams.js"
grep -q 'qwertyStreams' "$tmp/streams.js"
curl -fsS --max-time 10 "$base/signin" -o "$tmp/signin.html"
test -s "$tmp/signin.html"
if [[ "${QWERTY_PROVE_OWNER:-0}" == 1 ]]; then
  prove_owner_login
  source staging/prove-theme.sh
  prove_qwerty_theme
fi
# Registration remains closed in the default disposable domain. Verify the real
# HTTP route and persisted migration, not only a successful binary build.
source staging/prove-registration-closed.sh
prove_registration_closed
if [[ "${QWERTY_PROVE_REGISTRATION:-0}" == 1 ]]; then
  [[ "${QWERTY_PROVE_OWNER:-0}" == 1 ]]
  prove_registration_mail
fi
echo "Real Emissary boot, transactional MongoDB and Qwerty asset loading passed"
