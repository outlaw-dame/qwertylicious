#!/usr/bin/env bash
set -euo pipefail
export MONGO_ROOT_PASSWORD="$(openssl rand -hex 24)" MONGO_APP_PASSWORD="$(openssl rand -hex 24)" MONGO_REPLICA_KEY="$(openssl rand -hex 48)" QWERTY_MASTER_KEY="$(openssl rand -hex 32)" QWERTY_DOMAIN_ID="$(openssl rand -hex 12)"
dc=(docker compose -p qwerty-auth-proof -f staging/compose.yml)
setup_container=qwerty-auth-proof-setup
host_header=(-H "Host: qwerty-app.railway.internal" -H "X-Forwarded-Proto: https")
cleanup() {
  rc=$?
  trap - EXIT
  if ((rc != 0)); then
    "${dc[@]}" ps -a || true
    "${dc[@]}" logs --no-color app 2>&1 | python3 staging/redact-logs.py | tail -n 150 || true
    "${dc[@]}" logs --no-color mongo 2>&1 | python3 staging/redact-logs.py | awk 'NR<=60 || /Mongo bootstrap:|MongoDB listener ready|Authenticated staging|AssertionError|MongoServerError|Error:|timed out|exited before bootstrap|"s":"[EF]"/ {print}' || true
  fi
  docker rm -f "$setup_container" >/dev/null 2>&1 || true
  "${dc[@]}" down -v --remove-orphans || true
  exit "$rc"
}
trap cleanup EXIT
# Verify the real configuration generator before building containers.
python3 staging/prove-app-config.py
# Qualify the database before spending resources building the application.
"${dc[@]}" up -d --build --wait --wait-timeout 240 mongo
echo "Authenticated database startup passed"
"${dc[@]}" up -d --build --no-deps app
wait_app() {
  for i in {1..60}; do
    if "${dc[@]}" exec -T app bash /usr/local/bin/qwerty-health >/dev/null 2>&1 && curl -fsS --max-time 2 "${host_header[@]}" http://localhost:18081/nodeinfo/2.0 2>/dev/null | jq -e '.version == "2.0"' >/dev/null; then return; fi
    if [[ "$("${dc[@]}" ps --status running -q app)" == "" ]]; then echo "Emissary stopped before readiness"; return 1; fi
    sleep 2
  done
  echo "Emissary did not serve the configured domain before the readiness deadline"
  "${dc[@]}" exec -T app bash /usr/local/bin/qwerty-health || true
  return 1
}
wait_app
asset="$(curl -fsS --max-time 10 "${host_header[@]}" http://localhost:18081/.templates/qwerty-conversations/stylesheet)"
[[ "$asset" == *conv-item-snippet* ]]
"${dc[@]}" exec -T mongo mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'const a=db.getSiblingDB("admin"); assert(a.auth("qwerty",process.env.MONGO_APP_PASSWORD).ok); const s=db.getMongo().startSession(); s.startTransaction(); s.getDatabase("qwerty-staging").stagingProof.insertOne({_id:"persist",ok:true}); s.commitTransaction(); s.endSession(); for(const [database,command] of [[a,{createUser:"forbidden",pwd:"not-a-real-password",roles:["root"]}],[db.getSiblingDB("qwerty-staging"),{createUser:"forbidden",pwd:"not-a-real-password",roles:["readWrite"]}],[db.getSiblingDB("unrelated"),{find:"private"}]]) { let code; try {code=database.runCommand(command).code} catch(e){code=e.code} assert(code === 13,"unexpected authorization result") }'
"${dc[@]}" exec -T mongo mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'let code; try {code=db.getSiblingDB("qwerty-staging").runCommand({find:"stagingProof"}).code} catch(e){code=e.code} assert(code === 13,"anonymous database access not rejected")'
echo "Scoped transaction and forbidden-operation checks passed"
# Exercise the persistent media mount as the actual non-root application identity.
"${dc[@]}" exec -T app gosu emissary sh -c 'umask 077; printf %s durable-media-proof > /data/originals/.qwerty-media-proof'
"${dc[@]}" stop app mongo
"${dc[@]}" up -d --wait --wait-timeout 240
wait_app
"${dc[@]}" exec -T mongo mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'const a=db.getSiblingDB("admin"); assert(a.auth("qwerty",process.env.MONGO_APP_PASSWORD).ok); assert(db.getSiblingDB("qwerty-staging").stagingProof.findOne({_id:"persist"})?.ok === true, "committed record missing")'
"${dc[@]}" exec -T app gosu emissary sh -c 'test "$(cat /data/originals/.qwerty-media-proof)" = durable-media-proof; rm /data/originals/.qwerty-media-proof'
echo "Authenticated staging containers, unauthorized access rejection, transaction and restart persistence passed"
echo "Non-root persistent media mount survived restart"
# Stop normal application before running isolated setup maintenance with the same volume.
"${dc[@]}" stop app
"${dc[@]}" run -d --no-deps --name "$setup_container" -e QWERTY_START_MODE=setup app >/dev/null
for i in {1..60}; do
  if docker exec "$setup_container" curl -fsS --max-time 2 http://localhost:18082/ -o /dev/null 2>/dev/null; then break; fi
  [[ "$(docker inspect --format '{{.State.Running}}' "$setup_container")" == true ]]
  sleep 2
done
docker exec "$setup_container" curl -fsS --max-time 5 http://localhost:18082/ -o /dev/null
[[ "$(docker exec "$setup_container" curl -sS --max-time 5 -o /dev/null -w '%{http_code}' -H 'X-Forwarded-For: 127.0.0.1' http://localhost:18082/)" == 404 ]]
ip="$(docker inspect --format '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$setup_container")"
[[ -n "$ip" ]]
set +e
docker exec "$setup_container" curl --noproxy '*' -sS --max-time 3 -o /dev/null -H 'Host: localhost' "http://$ip:18082/"
setup_rc=$?
docker exec "$setup_container" curl --noproxy '*' -sS --max-time 3 -o /dev/null http://127.0.0.1:8080/nodeinfo/2.0
serve_rc=$?
set -e
[[ "$setup_rc" == 7 && "$serve_rc" == 7 ]]
# Exercise the actual operator path with synthetic data. Never print the password.
owner_password="$(openssl rand -hex 24)"
printf '%s\n' 'Staging Proof Owner' 'hosted_proof_owner' 'hosted_proof_owner@example.invalid' "$owner_password" "$owner_password" | docker exec -i "$setup_container" bash /usr/local/bin/qwerty-owner-bootstrap
unset owner_password
if docker exec "$setup_container" bash /usr/local/bin/qwerty-owner-bootstrap </dev/null; then
  echo "Repeat owner bootstrap unexpectedly succeeded"; exit 1
fi
"${dc[@]}" exec -T mongo mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'const a=db.getSiblingDB("admin"); assert(a.auth("qwerty",process.env.MONGO_APP_PASSWORD).ok); const u=db.getSiblingDB("qwerty-staging").User; assert(u.countDocuments({isOwner:true})===1); assert(u.countDocuments({username:"hosted_proof_owner",isOwner:true})===1)'
echo "Native operator bootstrap created exactly one owner; repeat refused"
docker stop --time 20 "$setup_container" >/dev/null
docker rm "$setup_container" >/dev/null
"${dc[@]}" up -d --no-deps app
wait_app
echo "Setup-only container refused non-loopback and normal-service connections; returned to serving mode"

