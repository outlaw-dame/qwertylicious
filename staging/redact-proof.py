"""Emit bounded diagnostics for disposable integration fixtures, not real servers."""
import json
import os
import pathlib
import re
import sys

root = pathlib.Path(sys.argv[1])
secrets = [os.environ.get("OWNER_PROOF_PASSWORD", "")]
try:
    config = json.loads((root / "config.json").read_text())
    secrets.extend(d.get("masterKey", "") for d in config["domains"])
except (OSError, ValueError, KeyError):
    pass
try:
    secrets.extend((root / "registration-redactions").read_text().splitlines())
except OSError:
    pass
for filename in ("setup.log", "server.log"):
    path = root / filename
    if path.exists():
        print(f"--- {filename} (redacted, final 100 lines) ---")
        for line in path.read_text(errors="replace").splitlines()[-100:]:
            for secret in secrets:
                if secret:
                    line = line.replace(secret, "[REDACTED]")
            line = re.sub(r"rc1\.[A-Za-z0-9_-]+", "[REDACTED_CONFIRMATION]", line)
            print(line)
