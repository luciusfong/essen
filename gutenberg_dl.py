# -*- coding: utf-8 -*-
"""Project Gutenberg book-text downloader.

Browse a category (bookshelf) from https://www.gutenberg.org/ebooks/categories
and download the plain-text of its books.

Usage
-----
  Double-click (or run with no args)  ->  graphical app
  python gutenberg_dl.py categories                 # list categories + ids
  python gutenberg_dl.py download <category|url|id> [options]

Examples
  python gutenberg_dl.py download 638 --limit 10 --out books   # Sci-Fi & Fantasy
  python gutenberg_dl.py download "Poetry" --limit 5
  python gutenberg_dl.py download https://www.gutenberg.org/ebooks/subject/138 -n 3

Options
  -n, --limit N     how many books (default 10)
  -o, --out DIR     output folder (default ./gutenberg_books)
  --raw             keep the Gutenberg header/footer (default: strip it)
  --delay SECONDS   pause between downloads (default 1.0, be polite)

Pure standard library — no pip installs required.
"""
import sys, os, re, time, argparse, html, urllib.request, urllib.error

BASE = "https://www.gutenberg.org"
CATEGORIES_URL = BASE + "/ebooks/categories"
UA = "Mozilla/5.0 (gutenberg_dl; personal use; +https://www.gutenberg.org)"

# ---------------------------------------------------------------- http ----
def fetch(url, timeout=30, retries=2):
    last = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            last = e
        except Exception as e:
            last = e
        time.sleep(1.0 * (attempt + 1))
    if last:
        raise last
    return None

def fetch_text(url, **kw):
    data = fetch(url, **kw)
    return data.decode("utf-8", "replace") if data is not None else None

# --------------------------------------------------------- categories ----
def get_categories():
    """Return [(name, bookshelf_id)] from the categories page."""
    page = fetch_text(CATEGORIES_URL) or ""
    out, seen = [], set()
    for m in re.finditer(r'href="/ebooks/bookshelf/(\d+)"[^>]*>([^<]+)', page):
        bid, name = m.group(1), html.unescape(m.group(2)).strip()
        if bid not in seen and name:
            seen.add(bid)
            out.append((name, bid))
    return out

# ------------------------------------------------------------ listing ----
def resolve_listing(target):
    """Turn a category name / bookshelf id / url into a listing URL."""
    t = str(target).strip()
    if t.startswith("http"):
        return t
    if t.isdigit():
        return BASE + "/ebooks/bookshelf/" + t
    for name, bid in get_categories():               # match a category name
        if t.lower() in name.lower():
            return BASE + "/ebooks/bookshelf/" + bid
    raise ValueError("Unknown category %r — run 'categories' to see the list." % target)

def collect_ids(listing_url, limit):
    """Walk the paginated listing and collect up to `limit` ebook ids, in order."""
    ids, seen = [], set()
    start = 1
    sep = "&" if "?" in listing_url else "?"
    for _ in range(60):                              # hard page cap
        url = listing_url if start == 1 else "%s%sstart_index=%d" % (listing_url, sep, start)
        page = fetch_text(url)
        if not page:
            break
        found = re.findall(r'class="booklink"[^>]*>\s*<a[^>]*href="/ebooks/(\d+)"', page)
        if not found:
            found = re.findall(r'href="/ebooks/(\d+)"', page)   # fallback
        new = 0
        for i in found:
            if i not in seen:
                seen.add(i); ids.append(i); new += 1
                if len(ids) >= limit:
                    return ids
        if new == 0:
            break
        start += 25
    return ids

# ------------------------------------------------------------- texts ----
TEXT_URLS = [
    BASE + "/cache/epub/{id}/pg{id}.txt",
    BASE + "/ebooks/{id}.txt.utf-8",
    BASE + "/files/{id}/{id}-0.txt",
    BASE + "/files/{id}/{id}.txt",
]
START_RE = re.compile(r"\*\*\* ?START OF TH(IS|E) PROJECT GUTENBERG EBOOK.*?\*\*\*", re.I)
END_RE   = re.compile(r"\*\*\* ?END OF TH(IS|E) PROJECT GUTENBERG EBOOK", re.I)

def get_book_text(book_id):
    for tpl in TEXT_URLS:
        txt = fetch_text(tpl.format(id=book_id))
        if txt and len(txt) > 500:
            return txt
    return None

def parse_title(raw):
    m = re.search(r"^\s*Title:\s*(.+)$", raw, re.M)
    return html.unescape(m.group(1).strip()) if m else None

def strip_boilerplate(text):
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    m = START_RE.search(text)
    if m: text = text[m.end():]
    m = END_RE.search(text)
    if m: text = text[:m.start()]
    return text.strip("\n")

def safe_name(s, fallback):
    s = re.sub(r"[\\/:*?\"<>|]+", " ", s or "").strip()
    s = re.sub(r"\s+", " ", s)
    return (s[:80] or fallback)

# ----------------------------------------------------------- driver ----
def download(target, limit=10, out="gutenberg_books", raw=False, delay=1.0, log=print):
    listing = resolve_listing(target)
    log("Listing: %s" % listing)
    ids = collect_ids(listing, limit)
    if not ids:
        log("No books found on that listing.")
        return 0
    log("Found %d book id(s): %s" % (len(ids), ", ".join(ids)))
    os.makedirs(out, exist_ok=True)
    ok = 0
    for n, bid in enumerate(ids, 1):
        try:
            raw_txt = get_book_text(bid)
            if not raw_txt:
                log("  [%d/%d] #%s  — no text file available, skipped" % (n, len(ids), bid)); continue
            title = parse_title(raw_txt) or ("ebook_" + bid)
            body = raw_txt if raw else strip_boilerplate(raw_txt)
            fname = "%s — %s.txt" % (safe_name(title, "ebook_" + bid), bid)
            path = os.path.join(out, fname)
            with open(path, "w", encoding="utf-8") as f:
                f.write(body)
            ok += 1
            log("  [%d/%d] #%s  %s  (%d KB)" % (n, len(ids), bid, title[:50], len(body) // 1024))
        except Exception as e:
            log("  [%d/%d] #%s  ERROR: %s" % (n, len(ids), bid, e))
        time.sleep(max(0.0, delay))
    log("Done. %d/%d saved to %s" % (ok, len(ids), os.path.abspath(out)))
    return ok

# -------------------------------------------------------------- cli ----
def cli(argv):
    p = argparse.ArgumentParser(prog="gutenberg_dl", description="Download book text from Project Gutenberg.")
    sub = p.add_subparsers(dest="cmd")
    sub.add_parser("categories", help="list categories and their ids")
    d = sub.add_parser("download", help="download books from a category/url/id")
    d.add_argument("target", help="category name, bookshelf id, or listing URL")
    d.add_argument("-n", "--limit", type=int, default=10)
    d.add_argument("-o", "--out", default="gutenberg_books")
    d.add_argument("--raw", action="store_true")
    d.add_argument("--delay", type=float, default=1.0)
    args = p.parse_args(argv)
    if args.cmd == "categories":
        for name, bid in get_categories():
            print("%5s  %s" % (bid, name))
    elif args.cmd == "download":
        download(args.target, args.limit, args.out, args.raw, args.delay)
    else:
        p.print_help()

# -------------------------------------------------------------- gui ----
def gui():
    import threading
    import tkinter as tk
    from tkinter import ttk, filedialog

    root = tk.Tk()
    root.title("Gutenberg Downloader")
    root.geometry("680x520")
    root.minsize(560, 440)
    pad = {"padx": 10, "pady": 6}

    frm = ttk.Frame(root, padding=12); frm.pack(fill="both", expand=True)
    ttk.Label(frm, text="Project Gutenberg  ·  book-text downloader",
              font=("Segoe UI", 13, "bold")).grid(row=0, column=0, columnspan=3, sticky="w")

    ttk.Label(frm, text="Category").grid(row=1, column=0, sticky="w", **pad)
    cat = ttk.Combobox(frm, width=42, state="readonly", values=["(loading categories…)"])
    cat.current(0); cat.grid(row=1, column=1, columnspan=2, sticky="we", **pad)

    ttk.Label(frm, text="How many").grid(row=2, column=0, sticky="w", **pad)
    count = tk.IntVar(value=10)
    ttk.Spinbox(frm, from_=1, to=200, textvariable=count, width=8).grid(row=2, column=1, sticky="w", **pad)
    strip = tk.BooleanVar(value=True)
    ttk.Checkbutton(frm, text="Strip Gutenberg header/footer", variable=strip).grid(row=2, column=2, sticky="w", **pad)

    ttk.Label(frm, text="Save to").grid(row=3, column=0, sticky="w", **pad)
    outvar = tk.StringVar(value=os.path.join(os.getcwd(), "gutenberg_books"))
    oe = ttk.Entry(frm, textvariable=outvar); oe.grid(row=3, column=1, sticky="we", **pad)
    def pick():
        d = filedialog.askdirectory()
        if d: outvar.set(d)
    ttk.Button(frm, text="Browse…", command=pick).grid(row=3, column=2, sticky="w", **pad)

    logbox = tk.Text(frm, height=15, wrap="word", state="disabled",
                     bg="#0f1115", fg="#cfe", insertbackground="#cfe", font=("Consolas", 9))
    logbox.grid(row=5, column=0, columnspan=3, sticky="nsew", padx=10, pady=(10, 4))
    frm.rowconfigure(5, weight=1); frm.columnconfigure(1, weight=1)

    def log(msg):
        logbox.configure(state="normal"); logbox.insert("end", str(msg) + "\n")
        logbox.see("end"); logbox.configure(state="disabled"); root.update_idletasks()

    cats = []
    def load_cats():
        try:
            data = get_categories()
            cats.extend(data)
            root.after(0, lambda: (cat.configure(values=[n for n, _ in data]), cat.current(0)))
            root.after(0, lambda: log("Loaded %d categories. Pick one and press Download." % len(data)))
        except Exception as e:
            root.after(0, lambda: log("Could not load categories: %s" % e))
    threading.Thread(target=load_cats, daemon=True).start()

    btn = ttk.Button(frm, text="Download")
    btn.grid(row=4, column=0, columnspan=3, sticky="we", padx=10, pady=8)
    def run():
        if not cats:
            log("Categories still loading…"); return
        i = cat.current()
        if i < 0: return
        name, bid = cats[i]
        btn.configure(state="disabled")
        def work():
            try:
                log("\n=== %s — up to %d book(s) ===" % (name, count.get()))
                download(bid, count.get(), outvar.get(), raw=not strip.get(), delay=1.0, log=lambda m: root.after(0, log, m))
            finally:
                root.after(0, lambda: btn.configure(state="normal"))
        threading.Thread(target=work, daemon=True).start()
    btn.configure(command=run)

    root.mainloop()

# ------------------------------------------------------------- main ----
if __name__ == "__main__":
    if len(sys.argv) > 1:
        cli(sys.argv[1:])
    else:
        try:
            gui()
        except Exception as e:
            print("GUI unavailable (%s).\nUse the command line, e.g.:\n"
                  "  python gutenberg_dl.py categories\n"
                  "  python gutenberg_dl.py download 638 --limit 5" % e)
