#!/usr/bin/env bash
# Sourced only by the disposable integration fixture after native startup.
prove_registration_closed() {
  local dbcmd=(docker exec "$mongo" mongosh --quiet qwerty-integration --eval)
  local before after method route status
  before="$("${dbcmd[@]}" 'print(db.User.countDocuments({}))' | tail -n 1)"
  [[ "$before" =~ ^[0-9]+$ ]]
  for route in /register /register/complete; do
    for method in GET HEAD POST; do
      if [[ "$method" == HEAD ]]; then
        status="$(curl -sS --max-time 10 --head -o /dev/null -w '%{http_code}' "$base$route")"
      elif [[ "$method" == POST ]]; then
        status="$(curl -sS --max-time 10 -H "Origin: $base" --data '' -o /dev/null -w '%{http_code}' "$base$route")"
      else
        status="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$base$route")"
      fi
      [[ "$status" == 404 ]] || { echo "Closed registration route $method $route returned $status" >&2; return 1; }
    done
  done
  after="$("${dbcmd[@]}" 'print(db.User.countDocuments({}))' | tail -n 1)"
  [[ "$before" == "$after" ]]
  "${dbcmd[@]}" 'const d=db.Domain.findOne({_id:ObjectId("000000000000000000000000")}); assert(d && d.databaseVersion >= 43, "registration migration missing"); const c=db.RegistrationConfirmation; const i=c.getIndexes().find(x=>x.name==="idx_RegistrationConfirmation_Expiry"); assert(i && i.key.expiresAt===1 && Number(i.expireAfterSeconds)===0, "incorrect receipt TTL index"); assert(c.countDocuments({})===0, "unexpected registration receipt");'
  echo "Native closed registration and durable receipt migration passed"
}
