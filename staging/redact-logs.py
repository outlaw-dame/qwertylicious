import os, sys, urllib.parse
keys = ("MONGO_ROOT_PASSWORD", "MONGO_APP_PASSWORD", "MONGO_REPLICA_KEY", "QWERTY_MASTER_KEY", "QWERTY_SMTP_PASSWORD", "QWERTY_SMTP_USERNAME")
values = {v for k in keys if (v := os.environ.get(k))}
values |= {urllib.parse.quote(v, safe="") for v in values}
for line in sys.stdin:
    for value in values:
        line = line.replace(value, "[REDACTED]")
    sys.stdout.write(line)
