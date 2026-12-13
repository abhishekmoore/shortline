import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from nginx_upsert import upsert

HTTP = """server {
  listen 80;
  server_name shortline.example;
  return 301 https://$host$request_uri;
}
"""

HTTPS = """server {
  listen 443 ssl;
  server_name shortline.example;
  ssl_certificate /etc/ssl/cert.pem;
  ssl_certificate_key /etc/ssl/key.pem;

  location /admin/ {
    proxy_pass http://127.0.0.1:8080/admin/;
  }

  location /health {
    proxy_pass http://127.0.0.1:8080/health;
  }

  location / {
    try_files $uri /index.html;
  }
}
"""

CG = """  location /candleguard/ {
    proxy_pass http://127.0.0.1:8082/candleguard/;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  location /candleguard-ui/ {
    alias /var/www/candleguard-ui/;
    index index.html;
    try_files $uri $uri/ /candleguard-ui/index.html;
  }

"""

def site(https_extra=""):
    return HTTP + "\n" + HTTPS.replace("  location / {\n", https_extra + "  location / {\n")


def test_two_servers_existing_correct():
    text = site(CG)
    updated, changed = upsert(text)
    assert changed is False
    assert updated == text
    assert updated.count("location / {") == 1
    assert "return 301" in updated
    assert "location /admin/" in updated
    assert "location /health" in updated


def test_two_servers_missing():
    text = site("")
    updated, changed = upsert(text)
    assert changed is True
    assert updated.count("/candleguard/") >= 1
    assert updated.count("location ^~ /candleguard-ui/") == 1
    assert "proxy_pass http://127.0.0.1:8082;" in updated
    assert "alias /var/www/candleguard-ui/;" in updated
    assert "return 301" in updated
    assert "location /admin/" in updated
    assert "location /health" in updated
    assert updated.count("location / {") == 1
    # HTTP block unchanged
    assert updated.split("server {")[1].count("location /candleguard") == 0


def test_incorrect_proxy_is_replaced():
    bad = CG.replace("127.0.0.1:8082", "127.0.0.1:9999")
    text = site(bad)
    updated, changed = upsert(text)
    assert changed is True
    assert "127.0.0.1:9999" not in updated
    assert "proxy_pass http://127.0.0.1:8082;" in updated
    assert updated.count("/candleguard/") >= 1


def test_two_location_slash_does_not_touch_http():
    # HTTP also has a location / that we must not use as the insertion point
    http_with_loc = """server {
  listen 80;
  server_name shortline.example;
  location / {
    return 301 https://$host$request_uri;
  }
}
"""
    text = http_with_loc + "\n" + HTTPS
    updated, changed = upsert(text)
    assert changed is True
    http_part = updated.split("listen 443")[0]
    assert "location /candleguard" not in http_part
    assert "return 301" in http_part
    assert updated.count("/candleguard/") >= 1


def test_cli_check_and_leave_file():
    text = site(CG)
    with tempfile.NamedTemporaryFile("w+", delete=False) as f:
        f.write(text)
        path = f.name
    r = subprocess.run([sys.executable, "deploy/nginx_upsert.py", "--check", path], capture_output=True, text=True)
    assert r.returncode == 0
    assert "NGINX_UNCHANGED" in r.stdout
    assert Path(path).read_text() == text
    Path(path).unlink()


def test_unparseable_leaves_file():
    with tempfile.NamedTemporaryFile("w+", delete=False) as f:
        f.write("server {\n  listen 443 ssl;\n")
        path = f.name
    r = subprocess.run([sys.executable, "deploy/nginx_upsert.py", path], capture_output=True, text=True)
    assert r.returncode != 0
    assert Path(path).read_text() == "server {\n  listen 443 ssl;\n"
    Path(path).unlink()




def test_caret_tilde_and_short_proxy_are_correct():
    existing = """  location ^~ /candleguard/ {
    proxy_pass http://127.0.0.1:8082;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
  }

  location ^~ /candleguard-ui/ {
    alias /var/www/candleguard-ui/;
    index index.html;
    try_files $uri $uri/ /candleguard-ui/index.html;
  }

"""
    text = site(existing)
    updated, changed = upsert(text)
    assert changed is False
    assert updated == text
    assert updated.count("location ^~ /candleguard/") == 1
    assert updated.count("location ^~ /candleguard-ui/") == 1
    assert "proxy_pass http://127.0.0.1:8082;" in updated
    # Must not add a second plain location.
    assert updated.count("location /candleguard/") == 0


def test_wrong_proxy_does_not_duplicate():
    bad = """  location ^~ /candleguard/ {
    proxy_pass http://127.0.0.1:9999;
  }

  location ^~ /candleguard-ui/ {
    alias /var/www/candleguard-ui/;
  }

"""
    text = site(bad)
    updated, changed = upsert(text)
    assert changed is True
    assert "127.0.0.1:9999" not in updated
    assert updated.count("location ^~ /candleguard/") == 1
    assert updated.count("location /candleguard/") == 0
    assert "proxy_pass http://127.0.0.1:8082;" in updated
    assert updated.count("location ^~ /candleguard-ui/") == 1


def test_missing_still_inserts_once():
    text = site("")
    updated, changed = upsert(text)
    assert changed is True
    assert updated.count("location ^~ /candleguard/") == 1
    assert updated.count("location ^~ /candleguard-ui/") == 1
    assert "proxy_pass http://127.0.0.1:8082;" in updated

if __name__ == "__main__":
    test_two_servers_existing_correct()
    test_two_servers_missing()
    test_incorrect_proxy_is_replaced()
    test_two_location_slash_does_not_touch_http()
    test_cli_check_and_leave_file()
    test_unparseable_leaves_file()
    test_caret_tilde_and_short_proxy_are_correct()
    test_wrong_proxy_does_not_duplicate()
    test_missing_still_inserts_once()
    print("ALL nginx updater tests passed")
