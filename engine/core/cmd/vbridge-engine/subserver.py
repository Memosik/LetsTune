#!/usr/bin/env python3
# LetsTune multilink API server: dynamic subscription endpoint /sub/<token>
# backed by a central store (/opt/letstune-sub/subscriptions.json).
# Legacy static URLs /<token>.json are served from the same store.
import base64
import hashlib
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

BASE_DIR = "/opt/letstune-sub"
STORE = os.path.join(BASE_DIR, "subscriptions.json")
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 18080


def load_store():
    store = {}
    try:
        with open(STORE, encoding="utf-8") as f:
            data = json.load(f)
            if isinstance(data, dict):
                store = data
    except Exception:
        pass
    try:
        for name in os.listdir(BASE_DIR):
            if name.endswith(".json") and name != "subscriptions.json":
                tok = name[:-5]
                if tok and tok not in store:
                    try:
                        with open(os.path.join(BASE_DIR, name), encoding="utf-8") as f:
                            payload = json.load(f)
                        store[tok] = {
                            "name": payload.get("name", ""),
                            "updatedAt": payload.get("updatedAt", 0),
                            "expiresAt": payload.get("expiresAt"),
                            "servers": payload.get("servers", []),
                        }
                    except Exception:
                        pass
    except Exception:
        pass
    return store


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))
        sys.stderr.flush()

    def _send(self, code, body, ctype="application/json", extra=None):
        if isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _stats(self, token, code, fmt):
        ua = (self.headers.get("User-Agent") or "-")[:80]
        print("sub-hit token=%s... code=%s format=%s ua=%s" % (token[:8], code, fmt, ua),
              file=sys.stderr, flush=True)

    def do_GET(self):
        u = urlparse(self.path)
        qs = parse_qs(u.query)
        fmt = (qs.get("format") or ["json"])[0]
        if u.path == "/health":
            return self._send(200, '{"ok":true}')
        token = None
        if u.path.startswith("/sub/"):
            token = u.path[5:].strip("/")
        elif u.path.startswith("/") and u.path.endswith(".json"):
            token = u.path[1:-5]
        if not token or "/" in token:
            return self._send(404, '{"error":"not found"}')
        entry = load_store().get(token)
        if not entry:
            self._stats(token, 404, fmt)
            return self._send(404, '{"error":"subscription not found"}',
                              extra={"Cache-Control": "no-store"})
        exp = entry.get("expiresAt")
        if exp and int(exp) < int(time.time() * 1000):
            self._stats(token, 410, fmt)
            return self._send(410, '{"error":"subscription expired"}',
                              extra={"Cache-Control": "no-store"})
        if entry.get("revoked"):
            self._stats(token, 404, fmt)
            return self._send(404, '{"error":"subscription not found"}',
                              extra={"Cache-Control": "no-store"})
        servers = [s for s in (entry.get("servers") or [])
                   if isinstance(s, dict) and s.get("enabled") is not False]
        payload = {"version": 1, "name": entry.get("name", ""),
                   "updatedAt": entry.get("updatedAt", 0), "servers": servers}
        if exp:
            payload["expiresAt"] = exp
        raw = json.dumps(payload, ensure_ascii=False).encode()
        etag = '"' + hashlib.sha256(raw).hexdigest()[:16] + '"'
        headers = {"Cache-Control": "public, max-age=120", "ETag": etag}
        if self.headers.get("If-None-Match") == etag:
            self._stats(token, 304, fmt)
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "public, max-age=120")
            self.end_headers()
            return
        self._stats(token, 200, fmt)
        if fmt == "base64":
            return self._send(200, base64.b64encode(raw).decode(),
                              "text/plain; charset=utf-8", headers)
        if fmt not in ("json", ""):
            return self._send(400, '{"error":"unsupported format"}',
                              extra={"Cache-Control": "no-store"})
        return self._send(200, raw, "application/json; charset=utf-8", headers)

    def do_HEAD(self):
        self.do_GET()


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
