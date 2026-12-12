from pathlib import Path
import sys

def is_inside_comment_or_string(src: str, pos: int) -> bool:
    i = 0
    in_squote = False
    in_dquote = False
    in_line = False
    in_block = False
    while i < pos:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < len(src) else ""
        if in_line:
            if ch == "\n":
                in_line = False
            i += 1
            continue
        if in_block:
            if ch == "*" and nxt == "/":
                in_block = False
                i += 2
            else:
                i += 1
            continue
        if not in_squote and not in_dquote:
            if ch == "#":
                in_line = True
                i += 1
                continue
            if ch == "/" and nxt == "*":
                in_block = True
                i += 2
                continue
        if not in_dquote and ch == "'" and (i == 0 or src[i - 1] != "\\"):
            in_squote = not in_squote
            i += 1
            continue
        if not in_squote and ch == '"' and (i == 0 or src[i - 1] != "\\"):
            in_dquote = not in_dquote
            i += 1
            continue
        i += 1
    return in_squote or in_dquote or in_line or in_block

def find_matching_brace(src: str, open_idx: int) -> int:
    if open_idx >= len(src) or src[open_idx] != "{":
        raise SystemExit("expected opening brace")
    depth = 0
    i = open_idx
    in_squote = False
    in_dquote = False
    while i < len(src):
        ch = src[i]
        nxt = src[i + 1] if i + 1 < len(src) else ""
        if not in_squote and not in_dquote and ch == "#":
            while i < len(src) and src[i] != "\n":
                i += 1
            continue
        if not in_squote and not in_dquote and ch == "/" and nxt == "*":
            i += 2
            while i + 1 < len(src) and not (src[i] == "*" and src[i + 1] == "/"):
                i += 1
            i = min(i + 2, len(src))
            continue
        if not in_dquote and ch == "'" and (i == 0 or src[i - 1] != "\\"):
            in_squote = not in_squote
            i += 1
            continue
        if not in_squote and ch == '"' and (i == 0 or src[i - 1] != "\\"):
            in_dquote = not in_dquote
            i += 1
            continue
        if in_squote or in_dquote:
            i += 1
            continue
        if ch == "{":
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    raise SystemExit("unclosed brace")

def strip_locations(src: str, name: str) -> str:
    out = []
    i = 0
    needle = f"location {name}"
    while True:
        j = src.find(needle, i)
        if j < 0:
            out.append(src[i:])
            break
        if is_inside_comment_or_string(src, j):
            out.append(src[i:j + len(needle)])
            i = j + len(needle)
            continue
        line_start = src.rfind("\n", 0, j) + 1
        brace = src.find("{", j)
        if brace < 0 or is_inside_comment_or_string(src, brace):
            raise SystemExit(f"unparseable {name}")
        k = find_matching_brace(src, brace)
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
    original = path.read_text()
    try:
        path.write_text(upsert(original))
    except SystemExit:
        path.write_text(original)
        raise
