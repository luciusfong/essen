# -*- coding: utf-8 -*-
"""Local web app for the Gutenberg downloader — wabi-sabi UI.

Run it (or double-click "Gutenberg Downloader.bat"):
    python app.py
A small local server starts and your browser opens a quiet, ink-on-washi page
where you pick a category, a count, and download book texts. Progress streams
live. Files are saved to ./gutenberg_books next to this script.

Pure standard library; reuses the download core in gutenberg_dl.py.
"""
import os, sys, json, threading, webbrowser, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import gutenberg_dl as gb

def _res_dir():
    """Where bundled resources live (handles PyInstaller one-file)."""
    if getattr(sys, "frozen", False):
        return getattr(sys, "_MEIPASS", os.path.dirname(sys.executable))
    return os.path.dirname(os.path.abspath(__file__))

def _data_dir():
    """Where to WRITE downloaded books. When frozen (installed/portable .exe) use a
    user-writable folder (Program Files isn't writable); in dev, next to the script."""
    if getattr(sys, "frozen", False):
        return os.path.join(os.path.expanduser("~"), "Gutenberg Books")
    return os.path.dirname(os.path.abspath(__file__))

HERE = _res_dir()
OUT_DIR = os.path.join(_data_dir(), "gutenberg_books")
PORT = 8777
UI_FILE = os.path.join(HERE, "wabi_ui.html")


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):           # keep the console quiet
        pass

    def _send(self, code, ctype, body):
        if isinstance(body, str):
            body = body.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        route = parsed.path

        if route == "/" or route == "/index.html":
            try:
                html = open(UI_FILE, encoding="utf-8").read()
            except Exception as e:
                html = "<h1>UI file missing</h1><p>%s</p>" % e
            return self._send(200, "text/html; charset=utf-8", html)

        if route == "/api/categories":
            try:
                cats = gb.get_categories()
                data = json.dumps([{"name": n, "id": i} for n, i in cats], ensure_ascii=False)
                return self._send(200, "application/json; charset=utf-8", data)
            except Exception as e:
                return self._send(500, "application/json; charset=utf-8",
                                  json.dumps({"error": str(e)}))

        if route == "/api/download":
            q = urllib.parse.parse_qs(parsed.query)
            cat = (q.get("cat") or [""])[0]
            limit = int((q.get("limit") or ["10"])[0])
            strip = (q.get("strip") or ["1"])[0] != "0"
            return self._stream_download(cat, limit, strip)

        if route == "/api/open":            # reveal the output folder
            try:
                os.makedirs(OUT_DIR, exist_ok=True)
                if sys.platform == "win32":
                    os.startfile(OUT_DIR)    # noqa
                return self._send(200, "application/json", json.dumps({"ok": True, "path": OUT_DIR}))
            except Exception as e:
                return self._send(500, "application/json", json.dumps({"error": str(e)}))

        return self._send(404, "text/plain", "not found")

    def _stream_download(self, cat, limit, strip):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Connection", "keep-alive")
        self.end_headers()

        def sse(line, event=None):
            try:
                msg = ""
                if event:
                    msg += "event: %s\n" % event
                msg += "data: %s\n\n" % str(line).replace("\n", " ")
                self.wfile.write(msg.encode("utf-8"))
                self.wfile.flush()
            except Exception:
                pass

        try:
            sse("収集をはじめます  ·  preparing…")
            gb.download(cat, limit=limit, out=OUT_DIR, raw=not strip, delay=1.0, log=sse)
            sse(os.path.abspath(OUT_DIR), event="done")
        except Exception as e:
            sse("ERROR: %s" % e, event="done")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    httpd = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    url = "http://127.0.0.1:%d/" % PORT
    print("Gutenberg Downloader running at %s" % url)
    print("Saving books to: %s" % OUT_DIR)
    print("(close this window to quit)")
    threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
