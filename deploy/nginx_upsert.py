from pathlib import Path
import sys

def strip_locations(src: str, name: str) -> str:
    out = []
    i = 0
    needle = f"location {name}"
    while True:
        j = src.find(needle, i)
        if j < 0:
            out.append(src[i:])
            break
        line_start = src.rfind("\n", 0, j) + 1
        brace = src.find("{", j)
        if brace < 0:
            raise SystemExit(f"unparseable {name}")
        depth = 0
        k = brace
        while k < len(src):
            if src[k] == "{":
                depth += 1
            elif src[k] == "}":
                depth -= 1
                if depth == 0:
                    k += 1
                    break
            k += 1
        else:
            raise SystemExit(f"unclosed {name}")
        out.append(src[i:line_start])
        i = k
        if i < len(src) and src[i] == "\n":
            i += 1
    return "".join(out)

BLOCK = """  location /candleguard/ {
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

def upsert(text: str) -> str:
    text = strip_locations(text, "/candleguard/")
    text = strip_locations(text, "/candleguard-ui/")
    needle = "  location / {\n"
    if text.count(needle) != 1:
        raise SystemExit("expected exactly one SPA location")
    return text.replace(needle, BLOCK + needle, 1)

if __name__ == "__main__":
    path = Path(sys.argv[1])
    path.write_text(upsert(path.read_text()))
