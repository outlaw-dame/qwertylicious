#!/usr/bin/env bash
# Only sourced by the disposable owner proof. No external SMTP or hosted writes.
start_registration_mail_fixture() {
  [[ "${QWERTY_PROVE_OWNER:-0}" == 1 && "${QWERTY_PROVE_REGISTRATION:-0}" == 1 ]]
  python3 -u staging/registration-mail-proof.py serve "$tmp" >"$tmp/smtp.log" 2>&1 &
  smtp_pid=$!
  for i in {1..30}; do
    kill -0 "$smtp_pid"
    if [[ -s "$tmp/smtp-port" ]]; then break; fi
    sleep 0.2
  done
  test -s "$tmp/smtp-port"
  python3 - "$tmp" <<'PY'
import json, pathlib, sys
root = pathlib.Path(sys.argv[1])
path = root / "config.json"
cfg = json.loads(path.read_text())
domain = cfg["domains"][0]
assert domain["hostname"] == "localhost"
assert domain["databaseName"] == "qwerty-integration"
assert domain["createOwner"] is False
domain["smtp"] = {"hostname": "127.0.0.1", "port": int((root / "smtp-port").read_text()), "tls": False}
domain["owner"] = {"displayName": "Proof Owner", "username": "proof_owner", "emailAddress": "proof_owner@example.invalid"}
path.write_text(json.dumps(cfg))
PY
}

prove_registration_mail() {
  local auth=(-b "$tmp/cookies" -H 'HX-Request: true' -H "Origin: $base")
  # Inspect the native settings form first, then require a persisted policy change.
  curl -fsS --max-time 20 "${auth[@]}" "$base/admin/domain/signup?registrationId=register-simple" -o "$tmp/registration-settings"
  grep -q 'registrationId=register-simple' "$tmp/registration-settings"
  local status
  status="$(curl -sS --max-time 20 "${auth[@]}" --data 'title=Proof+signup&confirmation=Check+your+email&outboxTemplate=qwerty-outbox' "$base/admin/domain/signup?registrationId=register-simple" -o "$tmp/registration-policy" -w '%{http_code}')"
  echo "Native registration settings submission HTTP $status"
  [[ "$status" =~ ^2[0-9][0-9]$ ]]
  docker exec "$mongo" mongosh --quiet qwerty-integration --eval 'const d=db.Domain.findOne({_id:ObjectId("000000000000000000000000")}); assert(d && d.registrationId==="register-simple","Native signup policy was not persisted"); assert(d.registrationData && d.registrationData.outboxTemplate==="qwerty-outbox","Native signup profile setting was not persisted"); assert(typeof d.registrationData.secret==="string" && d.registrationData.secret.length>0,"Native signup secret was not initialized")' >/dev/null
  echo "Native signup policy persisted"
  python3 staging/registration-mail-proof.py begin "$tmp"
  # Continue the same synthetic registration on a new native process; retain the
  # exact domain identity, key, captured mail and database. No configuration writes.
  restart_proof_backend
  python3 staging/registration-mail-proof.py complete "$tmp"
  curl -fsS --max-time 20 "${auth[@]}" --data '' "$base/admin/domain/signup?registrationId=" -o "$tmp/registration-policy-closed"
  for i in {1..30}; do
    if [[ "$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' "$base/register")" == 404 ]]; then break; fi
    sleep 0.2
  done
  [[ "$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' "$base/register")" == 404 ]]
  docker exec "$mongo" mongosh --quiet qwerty-integration --eval 'assert(!db.Domain.findOne({_id:ObjectId("000000000000000000000000")}).registrationId); assert(db.RegistrationConfirmation.countDocuments({})===1); assert(db.User.countDocuments({username:"registration_proof"})===1)' >/dev/null
  echo "Native registration policy closed after the synthetic onboarding journey"
  restart_proof_backend
  python3 staging/registration-mail-proof.py verify "$tmp"
  [[ "$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' "$base/register")" == 404 ]]
  echo "Native account, receipt and closed registration policy persisted across process restarts"
}
