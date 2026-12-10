# Gutenberg Downloader  ·  間

A small **native Windows app** that downloads book **plain-text** from Project
Gutenberg (https://www.gutenberg.org/ebooks/categories). Wabi-sabi UI
(ink-on-washi), shown in a real desktop window.

## Use it — the app
Double-click **`Gutenberg-Downloader.exe`** (no Python needed). A quiet window opens:
1. Pick a **类目 / Category** (loaded live from Gutenberg).
2. Set a **数量 / Count**.
3. Press **收集 / Gather** — progress streams live in the log.
4. **打开保存目录** opens the output folder.

Books are saved to **`gutenberg_books/`** next to the .exe, as `Title — <id>.txt`,
with the Gutenberg header/footer stripped (untick the dot to keep them).

> No-exe fallback: `Run (Python, no exe).bat` (or `python win_app.py`) shows the
> same native window; `python app.py` opens it in your browser instead.

## Essentials library (~1,870 titles)
`essentials.txt` is a curated, priority-ordered list of the essential books in
**philosophy, history and literature**: tier 1 = core canon, tier 2 = major works,
tier 3 = breadth. `download_essentials.py` looks each entry up in Gutenberg's
official catalogue and downloads every one it finds, in that order, into the
same `gutenberg_books` folder the app uses.

Double-click **`Download essentials (Python).bat`**, or:
```
python download_essentials.py --list     # preview what will be fetched (writes essentials_report.txt)
python download_essentials.py --reset    # empty the collection, then download
python download_essentials.py            # download / resume
python download_essentials.py --limit 300   # optional: stop after 300
```
It resumes where it left off and skips books already in the folder. At the polite
default of 1 second between books, the full list takes roughly 1–2 hours.
`essentials_report.txt` lists what each entry resolved to and which entries aren't
on Gutenberg (still in copyright, or under another title). Edit `essentials.txt` to
add, remove or reorder books; the format is explained at the top of that file.

## Essentials reader — web app and Android app
A reader for the essentials list: **subject → author → work**, authors and works in
priority order (relevance, then importance), a reader with **only a progress bar**
for scrolling (tap or drag it to move through the book), **bookmarks**, automatic
resume, text size and dark mode.

**Web app (PC):** double-click **`Run reader (Python).bat`** (or `python reader_server.py`).
Books already in `gutenberg_books` open straight from disk; the rest are fetched from
Gutenberg when you open them. `python reader_server.py --lan` prints an address you
can open on a phone on the same Wi-Fi.

**Android:** install **`Essentials-Reader.apk`** (allow "install unknown apps" for
your file manager or browser). Books are fetched from Gutenberg when opened and kept
for offline reading. To put your downloaded collection on the phone: copy the
`gutenberg_books` folder to the phone, tap **Import books** in the app and pick that
folder; every book is copied into the app.

**Highlight:** select text and tap **Highlight**; it stays marked in the book and is
listed under **Saved** (and ☰ in the reader). Tap a highlight in the text to remove it.
**Continue reading:** long-press a card to take it off the row; this clears its progress (bookmarks and highlights stay).

**Translate:** select a word or passage while reading and tap **Translate**; the
translation appears at the bottom (choose the language under **Aa**). It uses the free
MyMemory service, so it needs internet, and the selected text is sent to MyMemory.
On Android the selection menu can also offer your installed Google Translate app.

**Books not on Gutenberg:** tap a title marked "not on Gutenberg" and attach your own
`.txt` or `.pdf`. It is read like any other book (progress bar, bookmarks, resume);
"Aa → Remove this file" takes it out again. PDFs need a text layer: scanned
page images can't be read. (PDF text extraction uses Mozilla's pdf.js, in `reader/pdf/`.)

First launch downloads Gutenberg's catalogue once (a few MB) to match the list.
Long-press "Essentials" at the top to rebuild the library after editing `essentials.txt`.
To rebuild the APK on Linux: `android/build_apk.sh` (needs Ubuntu's `aapt apksigner
zipalign android-sdk-platform-23 dalvik-exchange`); keep `android/essentials.keystore`,
since updates must be signed with the same key.

**Automatic builds (GitHub Actions):** every push to `main` and every pull request
builds the APK and attaches it to the workflow run as an artifact. Pushing a version
tag, e.g. `v1.2` or `v1.2.3`, also creates a GitHub Release with the APK attached; the
tag sets the app's version (versionName `1.2.3`, versionCode `10203`), so use
increasing versions. One-time setup: add the keystore as a repository secret named
`ANDROID_KEYSTORE_BASE64` (Settings → Secrets and variables → Actions), using the
output of `base64 -w0 android/essentials.keystore`. Without that secret, branch
builds use a throwaway key (they won't install over the released app) and tag
releases fail on purpose.

## Rebuild the .exe (if you change the code)
```
pip install pywebview pyinstaller
pyinstaller --noconfirm --onefile --windowed --name "Gutenberg-Downloader" \
  --add-data "wabi_ui.html;." --collect-all webview --collect-all clr_loader \
  --collect-all pythonnet --hidden-import clr win_app.py
```
The native window uses Edge **WebView2** (preinstalled on Windows 11).

## Files
`win_app.py` native shell · `app.py` local server + SSE · `wabi_ui.html` the UI ·
`gutenberg_dl.py` download core + CLI.

## Use it (command line)
```
python gutenberg_dl.py categories                       # list categories + ids
python gutenberg_dl.py download 638 --limit 10          # Sci-Fi & Fantasy, 10 books
python gutenberg_dl.py download "Poetry" -n 5 -o poems  # by category name
python gutenberg_dl.py download https://www.gutenberg.org/ebooks/subject/138 -n 3
```
Options: `-n/--limit`, `-o/--out`, `--raw` (keep boilerplate), `--delay` (seconds
between downloads, default 1.0 — please stay polite to Gutenberg's servers).

## Notes
- Accepts a **category name**, a **bookshelf id** (the number from the categories
  page), or any Gutenberg **listing URL** (bookshelf / subject / search).
- Tries several text URLs per book and skips ones with no plain-text edition.
- Project Gutenberg asks that you not hammer their site; keep counts and rate
  reasonable. For large bulk needs they provide official mirrors/feeds.
