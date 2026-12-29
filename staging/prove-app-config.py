"""Exercise the actual hosted config generator with synthetic values only."""
import json
import os
import subprocess

BASE = {
    "PATH": os.environ["PATH"],
    "MONGO_APP_PASSWORD": "m" * 32,
    "MONGO_MEMBER_HOST": "mongo:27017",
    "QWERTY_MASTER_KEY": "a" * 64,
    "QWERTY_HOSTNAME": "staging.example.invalid",
    "QWERTY_DOMAIN_ID": "b" * 24,
}
SMTP = {
    "QWERTY_SMTP_HOSTNAME": "smtp.example.invalid",
    "QWERTY_SMTP_PORT": "465",
    "QWERTY_SMTP_USERNAME": "proof@example.invalid",
    "QWERTY_SMTP_PASSWORD": 'synthetic $ secret " \\ &',
    "QWERTY_SMTP_FROM": "mail@example.invalid",
}


def run(overrides, valid=True):
    result = subprocess.run(["bash", "staging/app-config.sh"],
                            env=BASE | overrides, capture_output=True,
                            timeout=10, check=False)
    assert (result.returncode == 0) == valid, "Unexpected configuration result"
    assert not any(value.encode() in result.stderr for value in
                   (BASE["MONGO_APP_PASSWORD"], BASE["QWERTY_MASTER_KEY"], SMTP["QWERTY_SMTP_PASSWORD"]))
    if not valid:
        assert not result.stdout, "Invalid configuration emitted output"
        return None
    return json.loads(result.stdout)


default = run({})
assert default["domains"][0]["label"] == "Qwerty Staging"
assert run({"QWERTY_LABEL": ""})["domains"][0]["label"] == "Qwerty Staging"
for label in (" ", "x" * 65, "test\nBcc: other", "site@example.invalid"):
    run({"QWERTY_LABEL": label}, valid=False)
site = run(SMTP | {"QWERTY_LABEL": "Qwerty."})["domains"][0]
assert site["label"] == site["owner"]["displayName"] == "Qwerty."
assert site["databaseName"] == "qwerty-staging"
assert site["createOwner"] is False
assert default["domains"][0]["owner"] == {}
assert "smtp" not in default["domains"][0]
assert default["domains"][0]["createOwner"] is False
assert default["trustForwardedHost"] is False
assert default["allowPrivateIPs"] is False
assert default["httpPort"] == 8080
full = run(SMTP)
domain = full["domains"][0]
assert domain["smtp"] == {"hostname": SMTP["QWERTY_SMTP_HOSTNAME"], "port": 465,
                          "username": SMTP["QWERTY_SMTP_USERNAME"],
                          "password": SMTP["QWERTY_SMTP_PASSWORD"], "tls": True}
assert domain["owner"] == {"displayName": "Qwerty Staging", "emailAddress": SMTP["QWERTY_SMTP_FROM"]}
assert domain["createOwner"] is False
for key in SMTP:
    run(SMTP | {key: ""}, valid=False)
for key, value in [
    ("QWERTY_SMTP_HOSTNAME", "https://smtp.example.invalid"),
    ("QWERTY_SMTP_HOSTNAME", "smtp..example.invalid"),
    ("QWERTY_SMTP_PORT", "0"),
    ("QWERTY_SMTP_PORT", "65536"),
    ("QWERTY_SMTP_PORT", "0465"),
    ("QWERTY_SMTP_FROM", "mail@example.invalid\nBcc: other@example.invalid"),
    ("QWERTY_SMTP_PASSWORD", "bad\nvalue"),
    ("QWERTY_SMTP_USERNAME", "bad\rvalue"),
]:
    run(SMTP | {key: value}, valid=False)
assert run({"PORT": "18080"})["httpPort"] == 18080
for port in ("0", "65536", "08080", "invalid", "-1"):
    run({"PORT": port}, valid=False)
print("Hosted configuration: disabled SMTP, complete TLS SMTP and invalid configurations passed")
