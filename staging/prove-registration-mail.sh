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
  curl -fsS --max-time 20 "${auth[@]}" --data 'title=Proof+signup&confirmation=Check+your+email&outboxTemplate=qwerty-outbox' "$base/admin/domain/signup?registrationId=register-simple" -o "$tmp/registration-policy"
  python3 staging/registration-mail-proof.py check "$tmp"
  curl -fsS --max-time 20 "${auth[@]}" --data '' "$base/admin/domain/signup?registrationId=" -o "$tmp/registration-policy-closed"
  for i in {1..30}; do
    if [[ "$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' "$base/register")" == 404 ]]; then break; fi
    sleep 0.2
  done
  [[ "$(curl -sS --max-time 3 -o /dev/null -w '%{http_code}' "$base/register")" == 404 ]]
  docker exec "$mongo" mongosh --quiet qwerty-integration --eval 'assert(!db.Domain.findOne({_id:ObjectId("000000000000000000000000")}).registrationId); assert(db.RegistrationConfirmation.countDocuments({})===1); assert(db.User.countDocuments({username:"registration_proof"})===1)' >/dev/null
  echo "Native registration policy closed after the synthetic onboarding journey"
}
