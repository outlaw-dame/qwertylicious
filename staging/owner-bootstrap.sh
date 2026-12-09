#!/usr/bin/env bash
# Run only in the isolated single-replica setup container via an authenticated
# operator shell. Never expose setup to public or forwarded requests.
set -euo pipefail
set +x
umask 077
[[ "${QWERTY_START_MODE:-serve}" == setup ]] || { echo "Requires private setup maintenance mode" >&2; exit 1; }
: "${QWERTY_DOMAIN_ID:?}"
[[ "$QWERTY_DOMAIN_ID" =~ ^[a-f0-9]{24}$ ]]
[[ "$(jq -r '.domains[0].domainId' /run/qwerty/config.json)" == "$QWERTY_DOMAIN_ID" ]]
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
trap 'exit 130' INT TERM
# Local lock is not a distributed lock. Run only with one maintenance replica.
exec 9>/run/qwerty/owner-bootstrap.lock
flock -n 9 || { echo "Another local bootstrap is running" >&2; exit 1; }
url="http://localhost:18082/domains/$QWERTY_DOMAIN_ID/users"
request=(curl --noproxy '*' -fsS --max-time 10 -H 'HX-Request: true' -H 'Origin: http://localhost:18082')
"${request[@]}" "$url" -o "$tmp/owners"
# Refuse if the response does not match the pinned native owner form or if
# ANY existing owner is present. Never update a user or reset credentials.
grep -Fq "id=\"form-NewUser\"" "$tmp/owners" || { echo "Unrecognized setup response" >&2; exit 1; }
if grep -Eq 'id="form-[a-fA-F0-9]{24}"' "$tmp/owners"; then
  echo "Existing owner present; bootstrap refused" >&2
  exit 1
fi
printf 'Owner display name: ' >&2
IFS= read -r display
printf 'Owner username: ' >&2
IFS= read -r username
printf 'Owner email: ' >&2
IFS= read -r email
printf 'Choose a strong password (at least 16 characters): ' >&2
IFS= read -rs password
printf '\nConfirm password: ' >&2
IFS= read -rs confirmation
printf '\n' >&2
[[ -n "$display" && ${#display} -le 100 && "$username" =~ ^[A-Za-z0-9_]{5,50}$ && "$email" == *@* && ${#email} -le 254 && ${#password} -ge 16 && ${#password} -le 72 && "$password" == "$confirmation" ]] || { echo "Invalid owner details or mismatched password" >&2; exit 1; }
printf %s "$display" > "$tmp/display"
printf %s "$username" > "$tmp/username"
printf %s "$email" > "$tmp/email"
printf %s "$password" > "$tmp/password"
unset password confirmation
# POST exactly once. Ambiguous outcomes require inspection, not retry.
"${request[@]}" --max-time 30 --data-urlencode "displayName@$tmp/display" --data-urlencode "username@$tmp/username" --data-urlencode "emailAddress@$tmp/email" --data-urlencode "password@$tmp/password" "$url" -o "$tmp/result" || { echo "Owner submission failed or outcome uncertain; inspect native owner list before any retry" >&2; exit 1; }
rm -f "$tmp/password"
"${request[@]}" "$url" -o "$tmp/owners"
grep -Eq 'id="form-[a-fA-F0-9]{24}"' "$tmp/owners" && grep -Fq "value=\"$username\"" "$tmp/owners" || { echo "Owner persistence not verified; inspect before retry" >&2; exit 1; }
echo "Native owner creation verified. Restore serving mode and verify authentication."
