import json
import subprocess
import sys
import tempfile
from pathlib import Path

VALIDATOR = r'''
import json, sys
path = sys.argv[1]
try:
    data = json.load(open(path))
except Exception:
    raise SystemExit(1)
if not isinstance(data, dict):
    raise SystemExit(1)
if data.get("process") != "UP":
    raise SystemExit(1)
if "engine" not in data:
    raise SystemExit(1)
'''

def validate(obj):
    with tempfile.NamedTemporaryFile("w", delete=False) as f:
        json.dump(obj, f)
        path = f.name
    r = subprocess.run([sys.executable, "-c", VALIDATOR, path], capture_output=True)
    Path(path).unlink()
    return r.returncode == 0

def validate_raw(text):
    with tempfile.NamedTemporaryFile("w", delete=False) as f:
        f.write(text)
        path = f.name
    r = subprocess.run([sys.executable, "-c", VALIDATOR, path], capture_output=True)
    Path(path).unlink()
    return r.returncode == 0

assert validate({"process": "UP", "engine": "RUNNING"}) is True
assert validate({"process": "UP", "engine": "STOPPED", "entriesEnabled": False}) is True
assert validate({"ok": True}) is False
assert validate({"process": "DOWN", "engine": "RUNNING"}) is False
assert validate_raw("<html>301</html>") is False
assert validate_raw("") is False

# Status gate: only 200 is accepted. 301/4xx/5xx fail before JSON is trusted.
def status_ok(code):
    return code == "200"

assert status_ok("200")
assert not status_ok("301")
assert not status_ok("404")
assert not status_ok("500")
assert not status_ok("000")

# Deploy script must use HTTPS local 443, not the HTTP redirect, and keep the 8082 check.
deploy = Path("deploy/candleguard-deploy.sh").read_text()
assert "https://127.0.0.1/candleguard/health" in deploy
assert 'curl -fsS http://127.0.0.1/candleguard/health' not in deploy
assert "curl -kfsS --max-redirs 0" in deploy
assert "-H \"Host: ${PROXY_HOST}\"" in deploy
assert "http://127.0.0.1:8082/candleguard/health" in deploy
assert "proxy health HTTP" in deploy
print("ALL proxy health tests passed")
