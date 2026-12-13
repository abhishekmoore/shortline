from pathlib import Path
import sys

# Both forms are correct. Production uses the shorter proxy_pass; do not rewrite it.
CG_PROXIES = (
    "proxy_pass http://127.0.0.1:8082;",
    "proxy_pass http://127.0.0.1:8082/candleguard/;",
)
CG_ALIAS = "alias /var/www/candleguard-ui/;"

BLOCK = """  location ^~ /candleguard/ {
    proxy_pass http://127.0.0.1:8082;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }

  location ^~ /candleguard-ui/ {
    alias /var/www/candleguard-ui/;
    index index.html;
    try_files $uri $uri/ /candleguard-ui/index.html;
  }

"""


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


def find_server_blocks(src: str):
    blocks = []
    i = 0
    while True:
        j = src.find("server", i)
        if j < 0:
            break
        if is_inside_comment_or_string(src, j):
            i = j + 6
            continue
        # require server as a directive word
        before = src[j - 1] if j else " "
        after = src[j + 6] if j + 6 < len(src) else ""
        if (before.isalnum() or before == "_") or (after.isalnum() or after == "_"):
            i = j + 6
            continue
        brace = src.find("{", j)
        if brace < 0 or is_inside_comment_or_string(src, brace):
            raise SystemExit("unparseable server block")
        end = find_matching_brace(src, brace)
        blocks.append((j, end))
        i = end
    return blocks


def is_https_block(block: str) -> bool:
    # HTTPS server listens on 443. HTTP redirect server listens on 80.
    lowered = block.lower()
    return "listen" in lowered and "443" in block and "ssl" in lowered


def location_block(block: str, name: str):
    """Find location [modifier] <name>, including location ^~ /candleguard/."""
    needle = name
    j = 0
    while True:
        k = block.find(needle, j)
        if k < 0:
            return None
        if is_inside_comment_or_string(block, k):
            j = k + len(needle)
            continue
        # Walk back to the location directive on this line.
        line_start = block.rfind("\n", 0, k) + 1
        prefix = block[line_start:k].strip()
        if not prefix.startswith("location"):
            j = k + len(needle)
            continue
        # Reject a longer path that merely contains this name (e.g. /candleguard-extra/).
        after = block[k + len(needle):k + len(needle) + 1]
        if after and after not in " \t{\n":
            j = k + len(needle)
            continue
        brace = block.find("{", k)
        if brace < 0 or is_inside_comment_or_string(block, brace):
            raise SystemExit(f"unparseable {name}")
        end = find_matching_brace(block, brace)
        return block[line_start:end]
    return None


def routes_correct(https: str) -> bool:
    cg = location_block(https, "/candleguard/")
    ui = location_block(https, "/candleguard-ui/")
    if not cg or not ui:
        return False
    proxy_ok = any(p in cg for p in CG_PROXIES)
    return proxy_ok and CG_ALIAS in ui


def strip_locations_in(src: str, name: str) -> str:
    """Remove every location of this path, including location ^~ forms, so we never duplicate."""
    out = []
    i = 0
    while True:
        j = src.find(name, i)
        if j < 0:
            out.append(src[i:])
            break
        if is_inside_comment_or_string(src, j):
            out.append(src[i:j + len(name)])
            i = j + len(name)
            continue
        line_start = src.rfind("\n", 0, j) + 1
        prefix = src[line_start:j].strip()
        if not prefix.startswith("location"):
            out.append(src[i:j + len(name)])
            i = j + len(name)
            continue
        after = src[j + len(name):j + len(name) + 1]
        if after and after not in " \t{\n":
            out.append(src[i:j + len(name)])
            i = j + len(name)
            continue
        brace = src.find("{", j)
        if brace < 0 or is_inside_comment_or_string(src, brace):
            raise SystemExit(f"unparseable {name}")
        k = find_matching_brace(src, brace)
        out.append(src[i:line_start])
        i = k
        if i < len(src) and src[i] == "\n":
            i += 1
    return "".join(out)


def upsert(text: str) -> tuple[str, bool]:
    """Return (text, changed). changed is False when both routes already exist and are correct."""
    servers = find_server_blocks(text)
    if not servers:
        raise SystemExit("no server blocks")
    https = [s for s in servers if is_https_block(text[s[0]:s[1]])]
    if len(https) != 1:
        raise SystemExit("expected exactly one HTTPS server block")
    start, end = https[0]
    block = text[start:end]
    if routes_correct(block):
        return text, False
    # Update only the HTTPS server. Never touch the HTTP redirect server or Shortline routes.
    updated = strip_locations_in(block, "/candleguard/")
    updated = strip_locations_in(updated, "/candleguard-ui/")
    needle = "  location / {\n"
    if updated.count(needle) != 1:
        raise SystemExit("expected exactly one SPA location in the HTTPS server")
    updated = updated.replace(needle, BLOCK + needle, 1)
    return text[:start] + updated + text[end:], True


def main():
    args = sys.argv[1:]
    check = False
    if args and args[0] == "--check":
        check = True
        args = args[1:]
    if len(args) != 1:
        raise SystemExit("usage: nginx_upsert.py [--check] <site>")
    path = Path(args[0])
    original = path.read_text()
    try:
        updated, changed = upsert(original)
    except SystemExit:
        # leave original file unmodified on failure
        path.write_text(original)
        raise
    if check:
        print("NGINX_NEEDS_UPDATE" if changed else "NGINX_UNCHANGED")
        raise SystemExit(1 if changed else 0)
    if changed:
        path.write_text(updated)
        print("NGINX_UPDATED")
    else:
        print("NGINX_UNCHANGED")


if __name__ == "__main__":
    main()
