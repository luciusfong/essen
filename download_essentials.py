# -*- coding: utf-8 -*-
"""Download a curated library of essential philosophy, history and literature.

The list lives in essentials.txt (author | title, in priority order). This script
looks every entry up in Project Gutenberg's official catalogue (one CSV download,
cached for a week), then downloads the plain text of each match in list order
(the whole list by default, or until --limit books are saved).

Usage
  python download_essentials.py --list           # preview: resolve the list, download nothing
  python download_essentials.py                  # download (resumes where it left off)
  python download_essentials.py --reset          # empty the collection first, then download
Options
  --limit N      stop after N books (default: no limit, the whole list)
  --out DIR      folder (default: the same gutenberg_books folder the app uses)
  --delay SEC    pause between books (default 1.0; please stay polite to Gutenberg)
  --raw          keep Gutenberg's header/footer
  --yes          don't ask before --reset deletes files

Pure standard library; reuses the download code in gutenberg_dl.py.
"""
import os, re, sys, csv, time, argparse, unicodedata

import gutenberg_dl as gb

HERE = os.path.dirname(os.path.abspath(__file__))
LIST_FILE = os.path.join(HERE, "essentials.txt")
CATALOG_URL = "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv"
# The plain CSV is large enough that Gutenberg's servers sometimes refuse it
# ("503 Response object too large"); the gzipped copy is about 5x smaller.
CATALOG_URLS = [
    "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz",
    "https://gutenberg.pglaf.org/cache/epub/feeds/pg_catalog.csv.gz",
    "https://aleph.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz",
    CATALOG_URL,
]


def fetch_catalog():
    """Catalogue CSV bytes, trying the compressed copy and mirrors first."""
    import gzip
    errors = []
    for url in CATALOG_URLS:
        try:
            data = gb.fetch(url, timeout=180, retries=1)
        except Exception as e:
            errors.append("%s: %s" % (url, e)); continue
        if not data:
            errors.append("%s: not found" % url); continue
        if data[:2] == b"\x1f\x8b":
            data = gzip.decompress(data)
        if data[:20].lstrip(b"\xef\xbb\xbf").startswith(b"Text#"):
            return data
        errors.append("%s: unexpected content" % url)
    sys.exit("Could not download the Gutenberg catalogue:\n  " + "\n  ".join(errors))
CACHE_MAX_AGE = 7 * 24 * 3600
MAX_VOLUMES = 12          # cap per "*" entry so one huge set can't eat the budget


def default_out():
    try:
        import app                      # same folder the window app saves to
        return app.OUT_DIR
    except Exception:
        return os.path.join(HERE, "gutenberg_books")


# ----------------------------------------------------------- matching ----
def fold(s):
    s = unicodedata.normalize("NFKD", s or "")
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = s.replace("’", "'").replace("&", " and ")
    return re.sub(r"[^a-z0-9']+", " ", s).strip()

VOL_RE = re.compile(r"\b(?:vol|volume|part|book|tome)\.?\s+([0-9]+|[ivxlc]+)\b", re.I)
ROMAN = {"i": 1, "v": 5, "x": 10, "l": 50, "c": 100}

def vol_number(title):
    m = VOL_RE.search(title)
    if not m:
        return None
    v = m.group(1).lower()
    if v.isdigit():
        return int(v)
    n = 0
    for a, b in zip(v, v[1:] + " "):
        n += -ROMAN[a] if ROMAN.get(b, 0) > ROMAN[a] else ROMAN[a]
    return n


def load_catalog(out_dir):
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, ".pg_catalog.csv")
    if not (os.path.exists(path) and time.time() - os.path.getmtime(path) < CACHE_MAX_AGE):
        print("Downloading the Gutenberg catalogue (one file, cached for a week)…")
        data = fetch_catalog()
        with open(path, "wb") as f:
            f.write(data)
    with open(path, encoding="utf-8", errors="replace", newline="") as f:
        rows = list(csv.DictReader(f))
    books = []
    for r in rows:
        if (r.get("Type") or "").strip() != "Text":
            continue
        if "en" not in [x.strip() for x in (r.get("Language") or "").split(";")]:
            continue
        num = (r.get("Text#") or "").strip()
        if not num.isdigit():
            continue
        title = re.sub(r"\s+", " ", r.get("Title") or "").strip()
        authors = r.get("Authors") or ""
        books.append({"id": int(num), "title": title, "ftitle": " %s " % fold(title),
                      "fauthors": fold(authors), "authors": authors})
    return books


def parse_list(path):
    entries = []
    with open(path, encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = [p.strip() for p in line.split("|")]
            if len(parts) < 2:
                continue
            e = {"line": n, "author": parts[0], "title": parts[1], "all": False, "ids": []}
            for opt in parts[2:]:
                if opt == "*":
                    e["all"] = True
                elif opt.lower().startswith("id="):
                    e["ids"] = [int(x) for x in re.findall(r"\d+", opt)]
            entries.append(e)
    return entries


STOP = set("a an the of and or in on to for by with from its his her their at as de la le".split())

def _match(title_q, author, anon, books, fuzzy=False):
    words = fold(title_q).split()
    sig = [w for w in words if w not in STOP] or words
    out = []
    for b in books:
        if not anon and author not in b["fauthors"]:
            continue
        if all(" %s " % w in b["ftitle"] for w in words):
            out.append((1.0, b))
        elif fuzzy and not anon:               # same author, most of the key words
            hit = sum(1 for w in sig if " %s " % w in b["ftitle"])
            if hit and hit / len(sig) >= 0.6:
                out.append((hit / len(sig), b))
    q = " %s " % " ".join(words)
    def rank(sb):
        score, b = sb
        t = b["ftitle"]
        return (-score,
                0 if t.strip() == q.strip() else 1,
                0 if t.startswith(q) or t.startswith(" the" + q) or t.startswith(" a" + q) else 1,
                len(t.split()) - len(words),
                b["id"])
    out.sort(key=rank)
    return [b for _, b in out]


def candidates(e, books):
    """Matches for an entry. Titles may list alternatives: "Tao Te Ching / Tao Teh King"."""
    author = fold(e["author"])
    anon = author in ("anonymous", "anon", "")
    titles = [t for t in e["title"].split(" / ") if t.strip()]
    for fuzzy in (False, True):
        for t in titles:
            got = _match(t, author, anon, books, fuzzy)
            if got:
                return got
    return []


def resolve(entries, books):
    by_id = {b["id"]: b for b in books}
    chosen, seen, missing = [], set(), []
    for e in entries:
        picks, cands = [], None
        if e["ids"]:
            picks = [by_id.get(i) or {"id": i, "title": e["title"], "authors": e["author"]} for i in e["ids"]]
        else:
            cands = candidates(e, books)
            if cands and e["all"]:
                complete = [c for c in cands if " complete " in c["ftitle"]]
                if complete:
                    picks = [complete[0]]
                else:
                    vols = {}
                    for c in cands:                      # best match per volume number
                        v = vol_number(c["title"])
                        if v is not None and v not in vols:
                            vols[v] = c
                    picks = [vols[v] for v in sorted(vols)][:MAX_VOLUMES] or [cands[0]]
            elif cands:
                picks = [cands[0]]
        picks = [p for p in picks if p["id"] not in seen]
        if not e["ids"] and not cands:
            missing.append(e)
        for p in picks:
            seen.add(p["id"])
            chosen.append((e, p))
    return chosen, missing


# ------------------------------------------------------------ actions ----
def existing_ids(out_dir):
    ids = set()
    if os.path.isdir(out_dir):
        for name in os.listdir(out_dir):
            m = re.search(r" — (\d+)\.txt$", name)
            if m:
                ids.add(int(m.group(1)))
    return ids


def reset(out_dir, assume_yes):
    if not os.path.isdir(out_dir):
        return
    files = [n for n in os.listdir(out_dir) if n.lower().endswith(".txt")]
    if not files:
        print("Collection is already empty.")
        return
    print("Reset will delete %d .txt file(s) in %s" % (len(files), out_dir))
    if not assume_yes and input("Type yes to continue: ").strip().lower() != "yes":
        sys.exit("Reset cancelled; nothing deleted.")
    for n in files:
        os.remove(os.path.join(out_dir, n))
    print("Collection reset.")


def main(argv=None):
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    p = argparse.ArgumentParser(description="Download the curated essentials list from Project Gutenberg.")
    p.add_argument("--limit", type=int, default=0, help="stop after N books (default 0 = the whole list)")
    p.add_argument("--out", default=default_out())
    p.add_argument("--delay", type=float, default=1.0)
    p.add_argument("--raw", action="store_true")
    p.add_argument("--list", action="store_true", help="resolve and report only; download nothing")
    p.add_argument("--reset", action="store_true", help="delete the collection's .txt files first")
    p.add_argument("--yes", action="store_true")
    p.add_argument("--file", default=LIST_FILE, help="list file (default essentials.txt)")
    a = p.parse_args(argv)

    out = os.path.abspath(a.out)
    limit = a.limit if a.limit > 0 else float("inf")
    entries = parse_list(a.file)
    books = load_catalog(out)
    chosen, missing = resolve(entries, books)

    report = os.path.join(out, "essentials_report.txt")
    with open(report, "w", encoding="utf-8") as f:
        f.write("Resolved %d entries to %d Gutenberg books (limit %s).\n\n" % (len(entries), len(chosen), "none" if a.limit <= 0 else a.limit))
        for i, (e, b) in enumerate(chosen, 1):
            f.write("%4d  #%-6s %s  [%s | %s]\n" % (i, b["id"], b["title"][:90], e["author"], e["title"]))
        f.write("\nNot found on Gutenberg (%d) — still in copyright or under another title:\n" % len(missing))
        for e in missing:
            f.write("  line %d: %s | %s\n" % (e["line"], e["author"], e["title"]))
    print("%d list entries -> %d Gutenberg books; %d not found. Details: %s"
          % (len(entries), len(chosen), len(missing), report))
    if a.list:
        return

    if a.reset:
        reset(out, a.yes)
    have = existing_ids(out)
    saved = len([1 for _, b in chosen if b["id"] in have])
    print("Saving to %s — %d of %d already there." % (out, saved, len(chosen) if a.limit <= 0 else min(a.limit, len(chosen))))
    for e, b in chosen:
        if saved >= limit:
            break
        if b["id"] in have:
            continue
        try:
            txt = gb.get_book_text(str(b["id"]))
            if not txt:
                print("  #%s  %s — no plain-text file, skipped" % (b["id"], b["title"][:60]))
                continue
            title = gb.parse_title(txt) or b["title"] or ("ebook_%s" % b["id"])
            body = txt if a.raw else gb.strip_boilerplate(txt)
            name = "%s — %s.txt" % (gb.safe_name(title, "ebook_%s" % b["id"]), b["id"])
            with open(os.path.join(out, name), "w", encoding="utf-8") as f:
                f.write(body)
            saved += 1
            print("  [%d/%d] #%s  %s  (%d KB)" % (saved, len(chosen) if a.limit <= 0 else a.limit, b["id"], title[:60], len(body) // 1024))
        except KeyboardInterrupt:
            print("\nStopped. Run again to resume."); return
        except Exception as ex:
            print("  #%s  ERROR: %s" % (b["id"], ex))
        time.sleep(max(0.0, a.delay))
    print("Done. %d books in %s" % (saved, out))


if __name__ == "__main__":
    main()
