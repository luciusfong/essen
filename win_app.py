# -*- coding: utf-8 -*-
"""Native Windows app shell for the Gutenberg downloader.

Runs the local server in a background thread and shows the wabi-sabi UI in a
real desktop window (via pywebview / Edge WebView2) — no browser tab, no console.
This is the file PyInstaller bundles into Gutenberg-Downloader.exe.
"""
import sys, time, threading, urllib.request
from http.server import ThreadingHTTPServer

import app  # reuses Handler, PORT, OUT_DIR, UI_FILE (resource-aware)


def _serve():
    httpd = ThreadingHTTPServer(("127.0.0.1", app.PORT), app.Handler)
    httpd.serve_forever()


def main():
    import os
    os.makedirs(app.OUT_DIR, exist_ok=True)
    threading.Thread(target=_serve, daemon=True).start()

    url = "http://127.0.0.1:%d/" % app.PORT
    for _ in range(60):                       # wait until the server answers
        try:
            urllib.request.urlopen(url, timeout=1); break
        except Exception:
            time.sleep(0.1)

    import webview
    webview.create_window("Gutenberg Downloader  ·  間",
                          url, width=880, height=780, min_size=(560, 520))
    webview.start()                            # blocks until the window closes


if __name__ == "__main__":
    main()
