#!/usr/bin/env bash
# Sourced by prove.sh only when QWERTY_PROVE_OWNER=1.
# Shared fixture creation and cleanup remain in prove.sh.
prove_private_owner() {
# The setup binary is the merged CI-qualified security revision; independent review remains a public release gate.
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
echo "Private setup HTTP listener responded"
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
echo "Non-loopback and forwarding requests rejected"
python3 - <<'PY' > "$tmp/owner-form"
import os,urllib.parse
print(urllib.parse.urlencode({"displayName":"Proof Owner","username":"proof_owner","emailAddress":"proof_owner@example.invalid","password":os.environ["OWNER_PROOF_PASSWORD"]}),end="")
PY
chmod 600 "$tmp/owner-form"
echo "Submitting synthetic owner to native setup service"
curl -fsS --max-time 20 -H 'HX-Request: true' -H "Origin: $setup" -H 'Content-Type: application/x-www-form-urlencoded' --data-binary "@$tmp/owner-form" "$setup/domains/$domain/users" -o "$tmp/owner-result"
echo "Owner setup response accepted"
kill -INT "$pid"; wait "$pid"; pid=""

}
prove_owner_login() {
# Do not accept a sign-in page or a redirect as evidence of authentication.
python3 - <<'PY' > "$tmp/signin-form"
import os,urllib.parse
print(urllib.parse.urlencode({"username":"proof_owner","password":os.environ["OWNER_PROOF_PASSWORD"]}),end="")
PY
chmod 600 "$tmp/signin-form"
bad_status="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -H "Origin: $base" -H 'HX-Request: true' --data 'username=proof_owner&password=incorrect-password' "$base/signin")"
[[ "$bad_status" =~ ^4[0-9][0-9]$ ]]
echo "Wrong password rejected ($bad_status)"
[[ "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -H "Origin: $base" -H 'HX-Request: true' -H 'Content-Type: application/x-www-form-urlencoded' --data-binary "@$tmp/signin-form" -c "$tmp/cookies" "$base/signin?next=/startup")" == 204 ]]
[[ "$(curl -sS --max-time 10 -b "$tmp/cookies" -o "$tmp/startup.html" -w '%{http_code}' "$base/startup")" == 200 ]]
echo "Owner-authenticated startup response returned"
grep -qi 'startup' "$tmp/startup.html"
# An anonymous request must not reach the owner-only startup page.
[[ "$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$base/startup")" != 200 ]]
echo "Private setup listener, owner provisioning, invalid login rejection and owner-only startup passed"

}
