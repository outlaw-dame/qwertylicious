#!/usr/bin/env bash
set -euo pipefail
export MONGO_ROOT_PASSWORD="$(openssl rand -hex 24)" MONGO_APP_PASSWORD="$(openssl rand -hex 24)" MONGO_REPLICA_KEY="$(openssl rand -hex 48)" QWERTY_MASTER_KEY="$(openssl rand -hex 32)" QWERTY_DOMAIN_ID="$(openssl rand -hex 12)"
dc=(docker compose -p qwerty-auth-proof -f staging/compose.yml)
cleanup() {
  rc=$?
  trap - EXIT
  if ((rc != 0)); then
    "${dc[@]}" ps -a || true
    "${dc[@]}" logs --no-color app 2>&1 | python3 staging/redact-logs.py | tail -n 150 || true
    "${dc[@]}" logs --no-color mongo 2>&1 | python3 staging/redact-logs.py | awk 'NR<=60 || /Mongo bootstrap:|MongoDB listener ready|Authenticated staging|AssertionError|MongoServerError|Error:|timed out|exited before bootstrap|"s":"[EF]"/ {print}' || true
  fi
  "${dc[@]}" down -v --remove-orphans || true
  exit "$rc"
}
trap cleanup EXIT
# Qualify the database before spending resources building the application.
"${dc[@]}" up -d --build --wait --wait-timeout 240 mongo
echo "Authenticated database startup passed"
"${dc[@]}" up -d --build --no-deps app
wait_app() {
  for i in {1..60}; do
    if curl -fsS --max-time 2 http://localhost:18081/nodeinfo/2.0 2>/dev/null | jq -e '.version == "2.0"' >/dev/null; then return; fi
    if [[ "$("${dc[@]}" ps --status running -q app)" == "" ]]; then echo "Emissary stopped before readiness"; return 1; fi
    sleep 2
  done
  echo "Emissary did not serve the configured domain before the readiness deadline"
  return 1
}
wait_app
asset="$(curl -fsS --max-time 10 http://localhost:18081/.templates/qwerty-conversations/stylesheet)"
[[ "$asset" == *conv-item-snippet* ]]
"${dc[@]}" exec -T mongo mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'const a=db.getSiblingDB("admin"); assert(a.auth("qwerty",process.env.MONGO_APP_PASSWORD).ok); const s=db.getMongo().startSession(); s.startTransaction(); s.getDatabase("qwerty-staging").stagingProof.insertOne({_id:"persist",ok:true}); s.commitTransaction(); s.endSession(); for(const [database,command] of [[a,{createUser:"forbidden",pwd:"not-a-real-password",roles:["root"]}],[db.getSiblingDB("qwerty-staging"),{createUser:"forbidden",pwd:"not-a-real-password",roles:["readWrite"]}],[db.getSiblingDB("unrelated"),{find:"private"}]]) { let code; try {code=database.runCommand(command).code} catch(e){code=e.code} assert(code === 13,"unexpected authorization result") }'
"${dc[@]}" exec -T mongo mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'let code; try {code=db.getSiblingDB("qwerty-staging").runCommand({find:"stagingProof"}).code} catch(e){code=e.code} assert(code === 13,"anonymous database access not rejected")'
echo "Scoped transaction and forbidden-operation checks passed"
"${dc[@]}" stop app mongo
"${dc[@]}" up -d --wait --wait-timeout 240
wait_app
"${dc[@]}" exec -T mongo mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' --quiet --eval 'const a=db.getSiblingDB("admin"); assert(a.auth("qwerty",process.env.MONGO_APP_PASSWORD).ok); assert(db.getSiblingDB("qwerty-staging").stagingProof.findOne({_id:"persist"})?.ok === true, "committed record missing")'
echo "Authenticated staging containers, unauthorized access rejection, transaction and restart persistence passed"
