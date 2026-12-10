# -*- coding: utf-8 -*-
"""Essentials reader — web app server.

    python reader_server.py          # opens the reader in your browser
    python reader_server.py --lan    # also reachable from your phone on the same Wi-Fi

Serves the reader (reader/), the curated list (essentials.txt), the Gutenberg
catalogue (cached, shared with download_essentials.py) and book texts. Books you
already downloaded into gutenberg_books are read from disk; anything else is
fetched from Project Gutenberg on demand (and then kept by the browser).

Pure standard library.
"""
import os, re, sys, json, time, socket, argparse, threading, webbrowser, mimetypes, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import gutenberg_dl as gb
import download_essentials as de

HERE = os.path.dirname(os.path.abspath(__file__))
WEB = os.path.join(HERE, "reader")
LIST = os.path.join(HERE, "essentials.txt")
OUT = os.path.abspath(de.default_out())
PORT = 8778
_cat_lock = threading.Lock()


def catalog_path():
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, ".pg_catalog.csv")
    with _cat_lock:
        if not (os.path.exists(path) and time.time() - os.path.getmtime(path) < de.CACHE_MAX_AGE):
            try:
                data = de.fetch_catalog()
                with open(path, "wb") as f:
                    f.write(data)
            except SystemExit as e:              # fetch_catalog exits on failure
                if not os.path.exists(path):
                    raise RuntimeError(str(e))
    return path


def translate(raw_path):
    """Selected text -> MyMemory (free, no key). Returns {"text"} or {"error"}."""
    q = urllib.parse.parse_qs(urllib.parse.urlparse(raw_path).query)
    text, to = (q.get("q") or [""])[0].strip(), (q.get("to") or [""])[0]
    if not text or len(text) > 500 or not re.fullmatch(r"[A-Za-z-]{2,10}", to or ""):
        return {"error": "nothing to translate"}
    url = "https://api.mymemory.translated.net/get?" + urllib.parse.urlencode({"q": text, "langpair": "en|" + to})
    try:
        j = json.loads((gb.fetch(url, timeout=20, retries=1) or b"{}").decode("utf-8", "replace"))
    except Exception as e:
        return {"error": "translation service unavailable (%s)" % e}
    t = (j.get("responseData") or {}).get("translatedText") or ""
    if str(t).startswith("MYMEMORY WARNING"):
        return {"error": "daily free translation limit reached"}
    if j.get("responseStatus") not in (200, "200") or not t:
        return {"error": "no translation"}
    return {"text": t}


def local_text(book_id):
    if os.path.isdir(OUT):
        suffix = " — %s.txt" % book_id
        for name in os.listdir(OUT):
            if name.endswith(suffix):
                with open(os.path.join(OUT, name), encoding="utf-8", errors="replace") as f:
                    return f.read()
    return None


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, ctype, body, cache=None, local=False):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache or "no-cache")
        if local:
            self.send_header("X-Source", "local")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urllib.parse.unquote(urllib.parse.urlparse(self.path).path)
        try:
            if path == "/essentials.txt":
                with open(LIST, "rb") as f:
                    return self._send(200, "text/plain; charset=utf-8", f.read())
            if path == "/tr":
                return self._send(200, "application/json; charset=utf-8", json.dumps(translate(self.path)))
            if path == "/gb/catalog":
                with open(catalog_path(), "rb") as f:
                    return self._send(200, "text/csv; charset=utf-8", f.read())
            m = re.match(r"^/gb/text/(\d+)$", path)
            if m:
                text = local_text(m.group(1))
                if text:                         # already on disk: the browser needn't keep a copy
                    return self._send(200, "text/plain; charset=utf-8", text, local=True)
                text = gb.get_book_text(m.group(1))
                if not text:
                    return self._send(404, "text/plain", "no plain-text file for this book")
                return self._send(200, "text/plain; charset=utf-8", text, "max-age=86400")
            name = "index.html" if path in ("/", "") else path.lstrip("/")
            full = os.path.normpath(os.path.join(WEB, name))
            if not full.startswith(WEB + os.sep) or not os.path.isfile(full):
                return self._send(404, "text/plain", "not found")
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            if ctype.startswith("text/") or ctype.endswith("javascript"):
                ctype += "; charset=utf-8"
            with open(full, "rb") as f:
                return self._send(200, ctype, f.read())
        except Exception as e:
            return self._send(502, "text/plain; charset=utf-8", "error: %s" % e)


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except Exception:
        return None
    finally:
        s.close()


def main():
    p = argparse.ArgumentParser(description="Serve the Essentials reader.")
    p.add_argument("--lan", action="store_true", help="listen on your network too, for phones/tablets")
    p.add_argument("--port", type=int, default=PORT)
    p.add_argument("--no-browser", action="store_true")
    a = p.parse_args()
    host = "0.0.0.0" if a.lan else "127.0.0.1"
    httpd = ThreadingHTTPServer((host, a.port), Handler)
    url = "http://127.0.0.1:%d/" % a.port
    print("Essentials reader running at %s" % url)
    if a.lan:
        ip = lan_ip()
        if ip:
            print("On your phone (same Wi-Fi), open:  http://%s:%d/" % (ip, a.port))
    print("Books already in %s are read from disk." % OUT)
    print("(close this window to stop)")
    if not a.no_browser:
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
