#!/usr/bin/env bash
# Only sourced by the disposable owner integration runner. No hosted database writes.
prove_qwerty_theme() {
  local route="$base/admin/domain/theme-switch"
  local auth=(-b "$tmp/cookies" -H 'HX-Request: true' -H "Origin: $base")
  local mongo_cmd=(docker exec "$mongo" mongosh --quiet qwerty-integration --eval)
  # Inspect the persisted domain, not an HTTP success or an asset that is available
  # even while a different theme is active.
  "${mongo_cmd[@]}" 'assert(db.Domain.findOne({themeId:"default"}) !== null, "unexpected initial theme")'
  local status
  status="$(curl -sS --max-time 10 -o /dev/null -w '%{http_code}' -H "Origin: $base" -H 'HX-Request: true' -X POST "$route?themeId=qwerty-theme")"
  [[ "$status" =~ ^4[0-9][0-9]$ || "$status" == 302 || "$status" == 303 ]]
  curl -fsS --max-time 10 "${auth[@]}" "$base/admin/domain/themes" -o "$tmp/themes.html"
  grep -q 'theme-confirm?themeId=qwerty-theme' "$tmp/themes.html"
  curl -fsS --max-time 10 "${auth[@]}" "$base/admin/domain/theme-confirm?themeId=qwerty-theme" -o "$tmp/theme-confirm.html"
  grep -q 'theme-switch?themeId=qwerty-theme' "$tmp/theme-confirm.html"
  curl -fsS --max-time 10 "${auth[@]}" -X POST "$route?themeId=nonexistent-proof-theme" -o "$tmp/theme-refusal.html"
  grep -q 'Theme Not Available' "$tmp/theme-refusal.html"
  "${mongo_cmd[@]}" 'assert(db.Domain.findOne({themeId:"default"}) !== null, "unauthorized or invalid theme persisted")'
  curl -fsS --max-time 20 "${auth[@]}" -X POST "$route?themeId=qwerty-theme" -o "$tmp/theme-result"
  "${mongo_cmd[@]}" 'assert(db.Domain.findOne({themeId:"qwerty-theme"}) !== null, "Qwerty theme not persisted")'
  echo "Native owner-only theme selection and invalid-theme rejection passed"
  # Create a non-owner through the real admin action. Leave profile template blank
  # deliberately: the native user service must apply the selected theme's default.
  curl -fsS --max-time 20 "${auth[@]}" --data 'displayName=Proof+Creator&username=proof_creator&emailAddress=proof_creator%40example.invalid&outboxTemplate=' "$base/admin/users/add" -o "$tmp/creator-result"
  "${mongo_cmd[@]}" 'const u=db.User.findOne({username:"proof_creator"}); assert(u !== null,"creator not saved"); assert(u.isOwner !== true,"unexpected admin privileges"); assert(u.outboxTemplate === "qwerty-outbox","incorrect default profile template"); const labels=db.Stream.find({parentId:u._id,templateId:"qwerty-collection"},{label:1,_id:0}).toArray().map(x=>x.label).sort(); assert(JSON.stringify(labels) === JSON.stringify(["About","Articles","Notes"]),"missing or duplicated initial profile collections")'
  echo "Native non-owner creation, default Qwerty outbox and three initial collections passed"
}
