/* Essentials reader — library by subject → author (in priority order), a reader
   whose only scroll control is a progress bar, and bookmarks.

   Runs the same in a browser (served by reader_server.py) and inside the Android
   app (served by its WebView). Both answer the same relative URLs:
     essentials.txt     the curated list (author | title, in priority order)
     gb/catalog         Project Gutenberg's catalogue CSV
     gb/text/<id>       a book's plain text
*/
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var LIB_KEY = "er.lib.v1", POS_KEY = "er.pos", BM_KEY = "er.bm", PREF_KEY = "er.prefs";
  var MAX_VOLUMES = 12;

  // ------------------------------------------------------------ storage --
  function load(k, d) { try { var v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { toast("Storage is full"); } }

  var idb = null;
  function db() {
    if (idb) return idb;
    idb = new Promise(function (res) {
      if (!window.indexedDB) return res(null);
      var r = indexedDB.open("essentials", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("texts"); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { res(null); };
    });
    return idb;
  }
  function textGet(id) {
    return db().then(function (d) {
      if (!d) return null;
      return new Promise(function (res) {
        var q = d.transaction("texts").objectStore("texts").get(String(id));
        q.onsuccess = function () { res(q.result || null); }; q.onerror = function () { res(null); };
      });
    });
  }
  function textPut(id, text) {
    return db().then(function (d) {
      if (!d) return;
      try { d.transaction("texts", "readwrite").objectStore("texts").put(text, String(id)); } catch (e) {}
    });
  }

  var prefs = load(PREF_KEY, { fs: 19, dark: false });
  function applyPrefs() {
    document.documentElement.classList.toggle("dark", !!prefs.dark);
    document.documentElement.style.setProperty("--fs", prefs.fs + "px");
    var m = document.querySelector('meta[name=theme-color]');
    if (m) m.content = prefs.dark ? "#1c1b18" : "#f3efe6";
  }
  applyPrefs();

  var toastT;
  function toast(msg) {
    var t = $("toast"); t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 2200);
  }
  function normId(x) { return /^\d+$/.test(String(x)) ? +x : String(x); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  // ------------------------------------------- the list (essentials.txt) --
  function parseList(text) {
    var entries = [], subject = "Literature", tier = 1, rank = 0;
    text.split(/\r?\n/).forEach(function (raw) {
      var line = raw.trim();
      if (!line) return;
      if (line[0] === "#") {
        var t = /^#\s*TIER\s*(\d)/i.exec(line); if (t) tier = +t[1];
        var s = /^#\s*---\s*([A-Za-z]+)/.exec(line); if (s) subject = s[1];
        return;
      }
      var parts = line.split("|").map(function (p) { return p.trim(); });
      if (parts.length < 2) return;
      var e = { rank: ++rank, tier: tier, subject: subject, author: parts[0], title: parts[1], all: false, ids: [] };
      parts.slice(2).forEach(function (o) {
        if (o === "*") e.all = true;
        else if (/^id=/i.test(o)) e.ids = (o.match(/\d+/g) || []).map(Number);
      });
      entries.push(e);
    });
    return entries;
  }

  // ---------------------------------- matching (same rules as the .py) --
  function fold(s) {
    s = (s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase();
    s = s.replace(/’/g, "'").replace(/&/g, " and ");
    return s.replace(/[^a-z0-9']+/g, " ").trim();
  }
  var STOP = {}; "a an the of and or in on to for by with from its his her their at as de la le".split(" ").forEach(function (w) { STOP[w] = 1; });
  var ROMAN = { i: 1, v: 5, x: 10, l: 50, c: 100 };
  function volNumber(title) {
    var m = /\b(?:vol|volume|part|book|tome)\.?\s+([0-9]+|[ivxlc]+)\b/i.exec(title);
    if (!m) return null;
    var v = m[1].toLowerCase();
    if (/^\d+$/.test(v)) return +v;
    var n = 0;
    for (var i = 0; i < v.length; i++) { var a = ROMAN[v[i]], b = ROMAN[v[i + 1]] || 0; n += b > a ? -a : a; }
    return n;
  }

  function parseCSV(text, onRow) {           // RFC 4180, streaming rows to onRow
    var row = [], field = "", i = 0, n = text.length, q = false, c;
    while (i < n) {
      c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { field += '"'; i += 2; continue; } q = false; i++; continue; }
        field += c; i++; continue;
      }
      if (c === '"') { q = true; i++; continue; }
      if (c === ",") { row.push(field); field = ""; i++; continue; }
      if (c === "\n" || c === "\r") {
        if (c === "\r" && text[i + 1] === "\n") i++;
        row.push(field); field = ""; onRow(row); row = []; i++; continue;
      }
      field += c; i++;
    }
    if (field || row.length) { row.push(field); onRow(row); }
  }

  function parseCatalog(text) {
    var books = [], head = null, ix = {};
    parseCSV(text, function (r) {
      if (!head) { head = r; r.forEach(function (h, k) { ix[h.trim()] = k; }); return; }
      if ((r[ix["Type"]] || "").trim() !== "Text") return;
      var langs = (r[ix["Language"]] || "").split(";").map(function (x) { return x.trim(); });
      if (langs.indexOf("en") < 0) return;
      var num = (r[ix["Text#"]] || "").trim();
      if (!/^\d+$/.test(num)) return;
      var title = (r[ix["Title"]] || "").replace(/\s+/g, " ").trim(), authors = r[ix["Authors"]] || "";
      books.push({ id: +num, title: title, ft: " " + fold(title) + " ", fa: fold(authors), authors: authors });
    });
    return books;
  }

  function matchTitle(titleQ, author, anon, pool, fuzzy) {
    var words = fold(titleQ).split(" ").filter(Boolean);
    var sig = words.filter(function (w) { return !STOP[w]; }); if (!sig.length) sig = words;
    var out = [];
    for (var k = 0; k < pool.length; k++) {
      var b = pool[k], ok = true;
      for (var j = 0; j < words.length; j++) if (b.ft.indexOf(" " + words[j] + " ") < 0) { ok = false; break; }
      if (ok) { out.push([1, b]); continue; }
      if (fuzzy && !anon) {
        var hit = 0; for (j = 0; j < sig.length; j++) if (b.ft.indexOf(" " + sig[j] + " ") >= 0) hit++;
        if (hit && hit / sig.length >= 0.6) out.push([hit / sig.length, b]);
      }
    }
    var q = " " + words.join(" ") + " ";
    function key(sb) {
      var t = sb[1].ft;
      return [-sb[0], t.trim() === q.trim() ? 0 : 1,
        (t.indexOf(q) === 0 || t.indexOf(" the" + q) === 0 || t.indexOf(" a" + q) === 0) ? 0 : 1,
        t.trim().split(" ").length - words.length, sb[1].id];
    }
    out.forEach(function (sb) { sb.k = key(sb); });
    out.sort(function (x, y) { for (var i = 0; i < 5; i++) if (x.k[i] !== y.k[i]) return x.k[i] < y.k[i] ? -1 : 1; return 0; });
    return out.map(function (sb) { return sb[1]; });
  }

  function candidates(e, books, byAuthor) {
    var author = fold(e.author), anon = author === "anonymous" || author === "anon" || author === "";
    var pool = books;
    if (!anon) {
      if (!byAuthor[author]) byAuthor[author] = books.filter(function (b) { return b.fa.indexOf(author) >= 0; });
      pool = byAuthor[author];
    }
    var titles = e.title.split(" / ").filter(function (t) { return t.trim(); });
    for (var f = 0; f < 2; f++) for (var t = 0; t < titles.length; t++) {
      var got = matchTitle(titles[t], author, anon, pool, f === 1);
      if (got.length) return got;
    }
    return [];
  }

  function resolveEntry(e, books, byAuthor, byId, seen) {
    var picks = [];
    if (e.ids.length) {
      picks = e.ids.map(function (i) { return byId[i] || { id: i, title: e.title, authors: e.author }; });
    } else {
      var c = candidates(e, books, byAuthor);
      if (c.length && e.all) {
        var complete = c.filter(function (b) { return b.ft.indexOf(" complete ") >= 0; });
        if (complete.length) picks = [complete[0]];
        else {
          var vols = {}, order = [];
          c.forEach(function (b) { var v = volNumber(b.title); if (v != null && !(v in vols)) { vols[v] = b; order.push(v); } });
          order.sort(function (a, b) { return a - b; });
          picks = order.slice(0, MAX_VOLUMES).map(function (v) { return vols[v]; });
          if (!picks.length) picks = [c[0]];
        }
      } else if (c.length) picks = [c[0]];
    }
    picks = picks.filter(function (p) { return !seen[p.id]; });
    picks.forEach(function (p) { seen[p.id] = 1; });
    return picks.map(function (p) { return { id: p.id, t: p.title, a: firstAuthor(p.authors) }; });
  }

  // "Eliot, George, 1819-1880; Smith, J [Translator]" -> "George Eliot"
  function firstAuthor(authors) {
    var people = (authors || "").split(";").map(function (s) { return s.trim(); })
      .filter(function (s) { return s && !/\[(translator|editor|illustrator|commentator|contributor|compiler)/i.test(s); });
    var p = people[0]; if (!p) return "";
    p = p.replace(/\[[^\]]*\]/g, "").replace(/\([^)]*\)/g, "");
    var parts = p.split(",").map(function (s) { return s.trim(); })
      .filter(function (s) { return s && !/\d/.test(s) && !/^(BCE|CE|active|approximately|Saint|Sir|graf|freiherr von|baron|ca\.?)$/i.test(s); });
    if (!parts.length) return "";
    return parts.length > 1 ? parts[1] + " " + parts[0] : parts[0];
  }

  // ---------------------------------------------------- build the library --
  var LIB = null;          // { entries:[...], key }

  function fetchText(url) {
    return fetch(url).then(function (r) { if (!r.ok) throw new Error(r.status + " " + url); return r.text(); });
  }

  function setup() {
    var msg = $("setupMsg"), bar = $("setupBar");
    $("setupRetry").hidden = true;
    show("setup");
    var listText;
    msg.textContent = "Reading the list…"; bar.style.width = "4%";
    fetchText("essentials.txt").then(function (t) {
      listText = t;
      var cached = load(LIB_KEY, null);
      if (cached && cached.listLen === t.length && Date.now() - cached.at < 30 * 864e5) { LIB = cached; return null; }
      msg.textContent = "Downloading the Gutenberg catalogue (once; a few MB)…"; bar.style.width = "12%";
      return fetchText("gb/catalog");
    }).then(function (csv) {
      if (csv === null) return;
      msg.textContent = "Reading the catalogue…"; bar.style.width = "45%";
      return new Promise(function (res) { setTimeout(function () { res(parseCatalog(csv)); }, 30); }).then(function (books) {
        if (books.length < 100) throw new Error("the catalogue looks empty");
        var entries = parseList(listText), byAuthor = {}, byId = {}, seen = {}, k = 0;
        books.forEach(function (b) { byId[b.id] = b; });
        return new Promise(function (res) {
          (function step() {
            var end = Math.min(entries.length, k + 40);
            for (; k < end; k++) entries[k].books = resolveEntry(entries[k], books, byAuthor, byId, seen);
            msg.textContent = "Matching the list to Gutenberg… " + k + " / " + entries.length;
            bar.style.width = (45 + 55 * k / entries.length) + "%";
            if (k < entries.length) setTimeout(step, 0); else res(entries);
          })();
        });
      }).then(function (entries) {
        entries.forEach(function (e) { delete e.ids; });
        LIB = { entries: entries, listLen: listText.length, at: Date.now() };
        save(LIB_KEY, LIB);
      });
    }).then(function () {
      buildIndex(); show("library"); renderLibrary();
      route();
    }).catch(function (err) {
      msg.textContent = "Couldn't prepare the library: " + err.message + ". Check the internet connection.";
      $("setupRetry").hidden = false;
    });
  }
  $("setupRetry").onclick = setup;

  var BOOK = {};       // id -> {id, t, a, entry, vol, user}
  // Your own files for works that aren't on Gutenberg. Keyed by the list line, so
  // they survive rebuilding the library. Text lives in IndexedDB under the same id.
  var USER_KEY = "er.user", USER = load(USER_KEY, {});
  function userId(e) {
    var s = e.subject + "|" + e.author + "|" + e.title, h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
    return "u" + h.toString(36);
  }
  var GROUPS = {};     // subject -> [{name, rank, works:[entry]}]
  function buildIndex() {
    BOOK = {}; GROUPS = {};
    var known = {};                // list author -> real name, from works that were found
    LIB.entries.forEach(function (e) {
      var k = e.subject + "|" + fold(e.author);
      if (e.books[0] && e.books[0].a && !known[k]) known[k] = e.books[0].a;
    });
    LIB.entries.forEach(function (e) {
      var anon = /^anonymous$/i.test(e.author);
      var name = (e.books[0] && e.books[0].a) || (!anon && known[e.subject + "|" + fold(e.author)]) || e.author;
      if (!name || (anon && !(e.books[0] && e.books[0].a))) name = "Anonymous";
      e.display = name;
      e.books.forEach(function (b, i) { BOOK[b.id] = { id: b.id, t: b.t, a: name, entry: e, vol: e.books.length > 1 ? i + 1 : 0 }; });
      e.uid = userId(e);
      var uf = USER[e.uid];
      if (!e.books.length && uf) BOOK[e.uid] = { id: e.uid, t: e.title.split(" / ")[0], a: name, entry: e, vol: 0, user: uf };
      var g = GROUPS[e.subject] || (GROUPS[e.subject] = {});
      var key = fold(name);
      (g[key] || (g[key] = { name: name, rank: e.rank, works: [] })).works.push(e);
    });
    Object.keys(GROUPS).forEach(function (s) {
      GROUPS[s] = Object.keys(GROUPS[s]).map(function (k) { return GROUPS[s][k]; })
        .sort(function (a, b) { return a.rank - b.rank; });          // by their most important work
    });
  }

  // -------------------------------------------------------------- views --
  var current = "setup";
  function show(v) {
    ["setup", "library", "reader"].forEach(function (x) { $(x).hidden = x !== v; });
    current = v;
  }

  // ------------------------------------------------------------ library --
  var tab = load("er.tab", "Philosophy");
  function renderTabs() {
    Array.prototype.forEach.call($("tabs").children, function (b) { b.classList.toggle("on", b.dataset.tab === tab); });
  }
  $("tabs").onclick = function (ev) {
    var b = ev.target.closest("button"); if (!b) return;
    tab = b.dataset.tab; save("er.tab", tab); renderTabs(); renderLibrary(); $("libScroll").scrollTop = 0;
  };
  var filterT;
  $("filter").oninput = function () { clearTimeout(filterT); filterT = setTimeout(renderLibrary, 150); };

  function pctOf(id) { var p = load(POS_KEY, {})[id]; return p ? p.pct : 0; }
  function displayTitle(e) { return e.books[0] ? cleanTitle(e.books[0].t, e.books.length > 1) : e.title.split(" / ")[0]; }
  function cleanTitle(t, multi) {
    t = t.split(/\r?\n/)[0];
    if (multi) t = t.replace(/\s*[—–-]+\s*(vol|volume|part|book|tome)\.?\s+([0-9]+|[ivxlc]+)\b.*$/i, "").replace(/,\s*(vol|volume)\.?\s+\S+.*$/i, "");
    return t;
  }

  function renderContinue() {
    var pos = load(POS_KEY, {});
    var recent = Object.keys(pos).map(normId).filter(function (id) { return BOOK[id] && pos[id].pct < 99.5 && !pos[id].hidden; })
      .sort(function (a, b) { return pos[b].at - pos[a].at; }).slice(0, 8);
    if (!recent.length || $("filter").value.trim() || tab === "Bookmarks") { $("continue").innerHTML = ""; return; }
    $("continue").innerHTML = '<div class="sec-h">Continue reading</div><div class="cont">' + recent.map(function (id) {
      var b = BOOK[id];
      return '<button class="cont-card" data-open="' + id + '"><b>' + esc(cleanTitle(b.t)) + '</b><small>' + esc(b.a) +
        '</small><div class="mini"><i style="width:' + pos[id].pct.toFixed(1) + '%"></i></div></button>';
    }).join("") + "</div>";
  }

  function renderLibrary() {
    renderTabs(); renderContinue();
    if (tab === "Bookmarks") return renderBookmarks($("list"), null);
    var q = fold($("filter").value), groups = GROUPS[tab] || [], html = [], n = 0, pos = load(POS_KEY, {});
    groups.forEach(function (g) {
      var hitAuthor = !q || fold(g.name).indexOf(q) >= 0;
      var works = g.works.filter(function (e) { return hitAuthor || fold(displayTitle(e) + " " + e.title).indexOf(q) >= 0; });
      if (!works.length) return;
      n++;
      html.push('<div class="author"><h3><span class="rank">' + (groups.indexOf(g) + 1) + '</span>' + esc(g.name) + "</h3>");
      works.forEach(function (e) {
        if (!e.books.length) {
          var uf = BOOK[e.uid] && BOOK[e.uid].user, up = pos[e.uid];
          if (uf) html.push('<button class="work" data-open="' + e.uid + '"><span class="t">' + esc(e.title.split(" / ")[0]) +
            '</span><span class="meta read">' + (up ? Math.round(up.pct) + "% · " : "") + "your " + esc(uf.kind) + "</span></button>");
          else html.push('<button class="work na" data-attach="' + e.uid + '"><span class="t">' + esc(e.title.split(" / ")[0]) + "</span></button>");
          return;
        }
        var first = e.books[0], p = pos[first.id];
        var meta = e.books.length > 1 ? e.books.length + " vols" : (p ? Math.round(p.pct) + "%" : "");
        html.push('<button class="work" data-open="' + first.id + '"' + (e.books.length > 1 ? ' data-vols="' + e.rank + '"' : "") +
          '><span class="t">' + esc(displayTitle(e)) + '</span><span class="meta' + (p ? " read" : "") + '">' + meta + "</span></button>");
        if (e.books.length > 1) html.push('<div class="vols" id="vols' + e.rank + '" hidden>' + e.books.map(function (b, i) {
          return '<button data-open="' + b.id + '" class="' + (pos[b.id] ? "read" : "") + '">' + (i + 1) + "</button>";
        }).join("") + "</div>");
      });
      html.push("</div>");
    });
    $("list").innerHTML = n ? html.join("") : '<div class="empty">Nothing matches.</div>';
  }

  // long-press a "Continue reading" card to take it off the row; this clears the
  // book's reading progress (bookmarks and highlights stay)
  var press = null, pressFired = false;
  $("libScroll").addEventListener("pointerdown", function (ev) {
    pressFired = false;                         // a new touch always starts fresh
    var card = ev.target.closest(".cont-card"); if (!card) return;
    press = { card: card, x: ev.clientX, y: ev.clientY, t: setTimeout(function () {
      pressFired = true; card.classList.remove("pressing");
      var id = normId(card.dataset.open), b = BOOK[id];
      if (b && confirm("Remove “" + cleanTitle(b.t) + "” from Continue reading?\n\nIts reading progress is cleared; bookmarks and highlights stay.")) {
        var pos = load(POS_KEY, {}); delete pos[id]; save(POS_KEY, pos);
        renderLibrary(); toast("Removed from Continue reading");
      }
    }, 600) };
    card.classList.add("pressing");
  });
  function endPress(ev) {
    if (!press) return;
    if (ev.type !== "pointermove" || Math.abs(ev.clientX - press.x) > 10 || Math.abs(ev.clientY - press.y) > 10) {
      clearTimeout(press.t); press.card.classList.remove("pressing"); press = null;
    }
  }
  ["pointerup", "pointercancel", "pointermove"].forEach(function (t) { $("libScroll").addEventListener(t, endPress); });
  $("libScroll").addEventListener("contextmenu", function (ev) { if (ev.target.closest(".cont-card")) ev.preventDefault(); });

  $("libScroll").onclick = function (ev) {
    if (pressFired) { pressFired = false; return; }
    var b = ev.target.closest("[data-open],[data-bm],[data-del],[data-attach],[data-hl],[data-hldel]"); if (!b) return;
    if (b.dataset.hldel) return delHighlight(+b.dataset.hldel);
    if (b.dataset.hl) return openHighlight(+b.dataset.hl);
    if (b.dataset.attach) return askAttach(b.dataset.attach);
    if (b.dataset.del) return delBookmark(+b.dataset.del);
    if (b.dataset.bm) return openBookmark(+b.dataset.bm);
    if (b.dataset.vols) { var v = $("vols" + b.dataset.vols); v.hidden = !v.hidden; return; }
    openBook(normId(b.dataset.open));
  };

  // ---------------------------------------------------------- bookmarks --
  function bookmarks() { return load(BM_KEY, []); }
  function renderBookmarks(el, bookId) {        // "Saved": highlights, then bookmarks
    var list = bookmarks().filter(function (b) { return bookId == null || b.id === bookId; })
      .sort(function (a, b) { return bookId == null ? b.at - a.at : a.p - b.p; });
    var hls = highlights().filter(function (h) { return bookId == null || h.id === bookId; })
      .sort(function (a, b) { return bookId == null ? b.at - a.at : (a.sp - b.sp) || (a.so - b.so); });
    if (!list.length && !hls.length) {
      el.innerHTML = '<div class="empty">' + (bookId == null
        ? "Nothing saved yet. While reading, tap ☆ to bookmark your place, or select text and tap Highlight."
        : "Nothing saved in this book yet. Tap ☆ to bookmark, or select text and tap Highlight.") + "</div>";
      return;
    }
    var html = "";
    if (hls.length) html += '<div class="sec-h">Highlights</div>' + hls.map(function (h) {
      return '<div class="bm-row"><button class="bm hl" data-hl="' + h.at + '">' + (bookId == null ? "<b>" + esc(h.title) + "</b>" : "") +
        "<small>" + (bookId == null ? esc(h.author) + " · " : "") + Math.round(h.pct) + "% · " + new Date(h.at).toLocaleDateString() +
        "</small><q>" + esc(h.text) + '</q></button><button class="bm-del" data-hldel="' + h.at + '" aria-label="Delete highlight">×</button></div>';
    }).join("");
    if (list.length) html += (hls.length ? '<div class="sec-h">Bookmarks</div>' : "") + list.map(function (b) {
      return '<div class="bm-row"><button class="bm" data-bm="' + b.at + '"><b>' + esc(bookId == null ? b.title : Math.round(b.pct) + "%") +
        "</b><small>" + (bookId == null ? esc(b.author) + " · " + Math.round(b.pct) + "% · " : "") + new Date(b.at).toLocaleDateString() +
        "</small><q>" + esc(b.snippet) + '</q></button><button class="bm-del" data-del="' + b.at + '" aria-label="Delete bookmark">×</button></div>';
    }).join("");
    el.innerHTML = html;
  }

  // ---------------------------------------------------------- highlights --
  // Stored as paragraph index + character offset at both ends, so they survive
  // text-size changes and re-opening the book.
  var HL_KEY = "er.hl";
  function highlights() { return load(HL_KEY, []); }
  function offsetIn(p, node, off) {
    var r = document.createRange(); r.selectNodeContents(p); r.setEnd(node, off); return r.toString().length;
  }
  function paraOf(node) { var el = node.nodeType === 1 ? node : node.parentElement; return el && el.closest("#rdText p"); }
  function addHighlight(range) {
    var sp = paraOf(range.startContainer), ep = paraOf(range.endContainer);
    if (!sp || !ep) return;
    var b = BOOK[R.id], h = {
      id: R.id, title: cleanTitle(b.t) + (b.vol ? " (vol. " + b.vol + ")" : ""), author: b.a,
      sp: +sp.dataset.i, so: offsetIn(sp, range.startContainer, range.startOffset),
      ep: +ep.dataset.i, eo: offsetIn(ep, range.endContainer, range.endOffset),
      text: "", pct: pct(), at: Date.now()
    };
    var parts = [];                               // paragraphs joined with a space
    for (var i = h.sp; i <= h.ep; i++) parts.push(R.text[i].slice(i === h.sp ? h.so : 0, i === h.ep ? h.eo : undefined));
    h.text = parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 500);
    if (!h.text) return;
    var list = highlights(); list.push(h); save(HL_KEY, list);
    window.getSelection().removeAllRanges();
    paintParas(h.sp, h.ep); toast("Highlighted");
  }
  function paintParas(from, to) {                 // (re)draw highlight marks in paragraphs from..to
    if (!R.paras.length) return;
    var mine = highlights().filter(function (h) { return h.id === R.id && h.ep >= from && h.sp <= to; });
    for (var i = Math.max(0, from); i <= Math.min(to, R.paras.length - 1); i++) {
      var text = R.text[i], segs = [];
      mine.forEach(function (h) {
        if (i < h.sp || i > h.ep) return;
        var a = i === h.sp ? h.so : 0, z = i === h.ep ? h.eo : text.length;
        if (z > a) segs.push([a, Math.min(z, text.length), h.at]);
      });
      if (!segs.length) { if (R.paras[i].firstElementChild) R.paras[i].textContent = text; continue; }
      segs.sort(function (x, y) { return x[0] - y[0]; });
      var html = "", at = 0;
      segs.forEach(function (sg) {
        var a = Math.max(sg[0], at); if (sg[1] <= a) return;
        html += esc(text.slice(at, a)) + '<mark data-hlat="' + sg[2] + '">' + esc(text.slice(a, sg[1])) + "</mark>"; at = sg[1];
      });
      R.paras[i].innerHTML = html + esc(text.slice(at));
    }
  }
  function delHighlight(at) {
    var h = highlights().filter(function (x) { return x.at === at; })[0];
    save(HL_KEY, highlights().filter(function (x) { return x.at !== at; }));
    if (h && current === "reader" && h.id === R.id) paintParas(h.sp, h.ep);
    if (current === "library") renderLibrary(); else if (!$("bmPanel").hidden) renderBookmarks($("bmPanel"), R.id);
    toast("Highlight removed");
  }
  function openHighlight(at) {
    var h = highlights().filter(function (x) { return x.at === at; })[0]; if (!h) return;
    if (current === "reader" && R.id === h.id) { $("bmPanel").hidden = true; goToPara(h.sp, true); return; }
    openBook(h.id, h.sp);
  }
  function delBookmark(at) {
    save(BM_KEY, bookmarks().filter(function (b) { return b.at !== at; }));
    if (current === "library") renderLibrary(); else { renderBookmarks($("bmPanel"), R.id); updateBmBtn(); }
    toast("Bookmark removed");
  }
  function openBookmark(at) {
    var b = bookmarks().filter(function (x) { return x.at === at; })[0]; if (!b) return;
    if (current === "reader" && R.id === b.id) { $("bmPanel").hidden = true; goToPara(b.p, true); return; }
    openBook(b.id, b.p);
  }

  // ------------------------------------------------------------- reader --
  var R = { id: null, paras: [], maxScroll: 1, saveT: null };
  var sc = $("rdScroll"), textEl = $("rdText");

  function stripBoilerplate(t) {
    t = t.replace(/\r\n?/g, "\n");
    var s = /\*\*\* ?START OF TH(IS|E) PROJECT GUTENBERG EBOOK.*?\*\*\*/i.exec(t); if (s) t = t.slice(s.index + s[0].length);
    var e = /\*\*\* ?END OF TH(IS|E) PROJECT GUTENBERG EBOOK/i.exec(t); if (e) t = t.slice(0, e.index);
    return t.replace(/^\n+|\n+$/g, "");
  }
  function toParagraphs(text) {
    var out = [];
    text.split(/\n[ \t]*\n+/).forEach(function (block) {
      var lines = block.split("\n").map(function (l) { return l.replace(/\s+$/, ""); }).filter(function (l) { return l.trim(); });
      if (!lines.length) return;
      var short = lines.filter(function (l) { return l.trim().length < 52; }).length;
      var one = lines.join(" ").trim();
      if (lines.length === 1 && one.length < 60 && one === one.toUpperCase() && /[A-Z]/.test(one)) out.push(["head", one]);
      else if (lines.length > 1 && short / lines.length >= 0.7) out.push(["verse", lines.map(function (l) { return l.trim(); }).join("\n")]);
      else out.push(["", lines.map(function (l) { return l.trim(); }).join(" ")]);
    });
    return out;
  }

  function getText(id) {
    return textGet(id).then(function (t) {
      if (t) return t;
      if (BOOK[id] && BOOK[id].user) throw new Error("your file is missing; attach it again");
      return fetch("gb/text/" + id).then(function (r) {
        if (!r.ok) throw new Error(r.status === 404 ? "no plain-text file" : "error " + r.status);
        var local = r.headers.get("X-Source") === "local";     // imported / on disk: no second copy
        return r.text().then(function (raw) {
          var body = stripBoilerplate(raw);
          if (body.length < 200) throw new Error("no readable text");
          if (!local) textPut(id, body);
          return body;
        });
      });
    });
  }

  function openBook(id, para) {
    var b = BOOK[id]; if (!b) return;
    closePanels();
    R.id = id; R.paras = []; R.text = [];
    $("rdTitle").textContent = cleanTitle(b.t) || b.entry.title;
    $("rdAuthor").textContent = b.a + (b.vol ? " · volume " + b.vol + " of " + b.entry.books.length : "") +
      (b.user ? " · your " + b.user.kind : "");
    $("rmFileBtn").hidden = !b.user;
    textEl.innerHTML = ""; $("rdLoading").hidden = false; $("rdLoading").textContent = "Opening…";
    $("rdHead").classList.remove("hide");
    show("reader"); setProgress(0);
    if (history.state !== "reader") history.pushState("reader", "");
    getText(id).then(function (text) {
      if (R.id !== id) return;
      var frag = document.createDocumentFragment();
      toParagraphs(text).forEach(function (p, i) {
        var el = document.createElement("p"); if (p[0]) el.className = p[0];
        el.textContent = p[1]; el.dataset.i = i; frag.appendChild(el); R.paras.push(el); R.text.push(p[1]);
      });
      textEl.appendChild(frag);
      $("rdLoading").hidden = true;
      paintParas(0, R.paras.length - 1);
      measure();
      var start = para != null ? para : (load(POS_KEY, {})[id] || {}).p || 0;
      goToPara(start, para != null);
      updateBmBtn();
    }).catch(function (err) {
      if (R.id !== id) return;
      $("rdLoading").textContent = "Couldn't open this book (" + err.message + "). Check the connection and try again.";
    });
  }

  function measure() { R.maxScroll = Math.max(1, sc.scrollHeight - sc.clientHeight); }
  window.addEventListener("resize", function () { if (current !== "reader" || !R.paras.length) return; var p = topPara(); measure(); goToPara(p); });

  function topPara() {                         // index of the first paragraph on screen
    var ps = R.paras, lo = 0, hi = ps.length - 1, y = sc.scrollTop + 60;
    if (!ps.length) return 0;
    while (lo < hi) { var mid = (lo + hi + 1) >> 1; if (ps[mid].offsetTop <= y) lo = mid; else hi = mid - 1; }
    return lo;
  }
  function goToPara(i, flash) {
    var el = R.paras[Math.max(0, Math.min(R.paras.length - 1, i | 0))]; if (!el) return;
    sc.scrollTop = Math.max(0, el.offsetTop - 60);
    if (flash) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
    onScroll();
  }
  function pct() { return Math.min(100, Math.max(0, sc.scrollTop / R.maxScroll * 100)); }
  function setProgress(p) {
    $("progFill").style.width = p + "%";
    $("progPct").textContent = (p >= 99.95 ? 100 : p < 10 ? p.toFixed(1) : Math.floor(p)) + "%";
    $("prog").setAttribute("aria-valuenow", Math.round(p));
  }

  var lastY = 0;
  function onScroll() {
    if (!R.paras.length) return;
    var p = pct(); setProgress(p);
    var y = sc.scrollTop;                       // header hides while reading down, returns on scroll up
    if (!dragging && y > lastY + 4 && y > 80 && panelsClosed()) $("rdHead").classList.add("hide");
    else if (y < lastY - 4) $("rdHead").classList.remove("hide");
    lastY = y;
    clearTimeout(R.saveT);
    R.saveT = setTimeout(savePos, 400);
    updateBmBtnSoon();
  }
  sc.addEventListener("scroll", onScroll, { passive: true });

  function savePos() {
    if (!R.id || !R.paras.length) return;
    var pos = load(POS_KEY, {}), b = BOOK[R.id];
    pos[R.id] = { p: topPara(), pct: pct(), at: Date.now(), title: b ? b.t : "" };
    save(POS_KEY, pos);
  }

  // the progress bar: tap or drag to move through the book
  var prog = $("prog"), dragging = false;
  function seek(ev) {
    var r = prog.querySelector(".prog-track").getBoundingClientRect();
    var f = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    sc.scrollTop = f * R.maxScroll; setProgress(f * 100);
  }
  prog.addEventListener("pointerdown", function (ev) {
    if (!R.paras.length) return;
    dragging = true; prog.classList.add("drag"); try { prog.setPointerCapture(ev.pointerId); } catch (e) {}
    measure(); seek(ev); ev.preventDefault();
  });
  prog.addEventListener("pointermove", function (ev) { if (dragging) seek(ev); });
  function endDrag() { if (!dragging) return; dragging = false; prog.classList.remove("drag"); savePos(); }
  prog.addEventListener("pointerup", endDrag); prog.addEventListener("pointercancel", endDrag);

  // tap the page to bring the header back
  sc.addEventListener("click", function (ev) {
    var m = ev.target.closest && ev.target.closest("mark[data-hlat]");
    if (m && window.getSelection().isCollapsed) {
      if (confirm("Remove this highlight?\n\n“" + m.textContent.slice(0, 120) + "”")) delHighlight(+m.dataset.hlat);
      return;
    }
    if (!panelsClosed()) return closePanels();
    $("rdHead").classList.toggle("hide");
  });

  // bookmarks in the reader
  function nearBookmark() {
    if (!R.paras.length) return null;
    var tp = topPara();
    return bookmarks().filter(function (b) { return b.id === R.id && Math.abs(b.p - tp) <= 2; })[0] || null;
  }
  var bmT;
  function updateBmBtnSoon() { clearTimeout(bmT); bmT = setTimeout(updateBmBtn, 120); }
  function updateBmBtn() { var on = !!nearBookmark(); $("bmBtn").textContent = on ? "★" : "☆"; $("bmBtn").classList.toggle("on", on); }
  $("bmBtn").onclick = function () {
    if (!R.paras.length) return;
    var near = nearBookmark();
    if (near) { delBookmark(near.at); return; }
    var i = topPara(), b = BOOK[R.id], snip = "";
    for (var k = i; k < R.paras.length && snip.length < 160; k++) snip += (snip ? " " : "") + R.paras[k].textContent;
    var list = bookmarks();
    list.push({ id: R.id, title: cleanTitle(b.t) + (b.vol ? " (vol. " + b.vol + ")" : ""), author: b.a, p: i, pct: pct(),
      snippet: snip.slice(0, 160), at: Date.now() });
    save(BM_KEY, list); updateBmBtn(); toast("Bookmarked at " + Math.round(pct()) + "%");
  };
  $("bmListBtn").onclick = function () {
    var p = $("bmPanel"), open = p.hidden; closePanels();
    if (open) { renderBookmarks(p, R.id); p.hidden = false; }
  };
  $("bmPanel").onclick = function (ev) {
    var b = ev.target.closest("[data-bm],[data-del],[data-hl],[data-hldel]"); if (!b) return;
    if (b.dataset.hldel) return delHighlight(+b.dataset.hldel);
    if (b.dataset.hl) return openHighlight(+b.dataset.hl);
    if (b.dataset.del) delBookmark(+b.dataset.del); else openBookmark(+b.dataset.bm);
  };

  // text size / theme
  $("fontBtn").onclick = function () { var p = $("fontPanel"), open = p.hidden; closePanels(); p.hidden = !open; };
  $("fontPanel").onclick = function (ev) {
    var b = ev.target.closest("[data-fs]"); if (!b) return;
    var keep = topPara();
    prefs.fs = Math.max(14, Math.min(30, prefs.fs + (+b.dataset.fs))); save(PREF_KEY, prefs); applyPrefs();
    measure(); goToPara(keep);
  };
  $("rmFileBtn").onclick = function () {
    var b = BOOK[R.id]; if (!b || !b.user) return;
    if (!confirm("Remove your file for “" + b.t + "” from the app? Its bookmarks go too.")) return;
    var uid = R.id; closeReader(); removeUserFile(uid); renderLibrary(); toast("File removed");
  };
  function toggleTheme() { prefs.dark = !prefs.dark; save(PREF_KEY, prefs); applyPrefs(); }
  $("themeBtn").onclick = toggleTheme; $("themeBtn2").onclick = toggleTheme;

  // ---------------------------------------------- translate a selection --
  // Select a word or passage, tap "Translate"; the text goes to the free MyMemory
  // service (through tr?q=…, answered by the app / server) and the result shows below.
  var LANGS = [["zh-CN","中文 (简体)"],["zh-TW","中文 (繁體)"],["ja","日本語"],["ko","한국어"],["es","Español"],
    ["fr","Français"],["de","Deutsch"],["it","Italiano"],["pt","Português"],["ru","Русский"],["ar","العربية"],
    ["hi","हिन्दी"],["id","Bahasa Indonesia"],["ms","Bahasa Melayu"],["vi","Tiếng Việt"],["th","ไทย"],
    ["tr","Türkçe"],["nl","Nederlands"],["pl","Polski"],["sv","Svenska"],["el","Ελληνικά"],["he","עברית"]];
  if (!prefs.lang) {                          // device language; English devices default to Chinese
    var nav = (navigator.language || "zh-CN"), hit = LANGS.filter(function (l) { return l[0] === nav || l[0] === nav.split("-")[0]; })[0];
    prefs.lang = hit ? hit[0] : (/^zh/i.test(nav) ? (/TW|HK|Hant/i.test(nav) ? "zh-TW" : "zh-CN") : "zh-CN");
    save(PREF_KEY, prefs);
  }
  $("trLang").innerHTML = LANGS.map(function (l) { return '<option value="' + l[0] + '">' + l[1] + "</option>"; }).join("");
  $("trLang").value = prefs.lang;
  $("trLang").onchange = function () { prefs.lang = this.value; save(PREF_KEY, prefs); };

  var chip = $("trChip"), selText = "", selRange = null, selT;
  function selectionInBook() {
    var s = window.getSelection && window.getSelection();
    if (!s || s.isCollapsed || !s.rangeCount || current !== "reader") return null;
    var r = s.getRangeAt(0);
    if (!textEl.contains(r.commonAncestorContainer)) return null;
    var t = s.toString().replace(/\s+/g, " ").trim();
    return t && t.length <= 500 ? { text: t, rect: r.getBoundingClientRect(), range: r.cloneRange() } : null;
  }
  document.addEventListener("selectionchange", function () {
    clearTimeout(selT);
    selT = setTimeout(function () {
      var s = selectionInBook();
      if (!s) { chip.hidden = true; return; }
      selText = s.text; selRange = s.range;
      var y = s.rect.bottom + 12;                       // below the selection: the system menu sits above it
      if (y > window.innerHeight - 90) y = Math.max(60, s.rect.top - 52);
      y = Math.min(Math.max(60, y), window.innerHeight - 90);       // always on screen
      chip.style.left = Math.min(window.innerWidth - 110, Math.max(110, s.rect.left + s.rect.width / 2)) + "px";
      chip.style.top = y + "px";
      chip.hidden = false;
    }, 250);
  });
  chip.addEventListener("pointerdown", function (ev) { ev.preventDefault(); });   // keep the selection
  $("trDo").onclick = function () { chip.hidden = true; translate(selText); };
  $("hlDo").onclick = function () { chip.hidden = true; if (selRange) addHighlight(selRange); };

  var TR_KEY = "er.tr";
  function translate(text) {
    var to = prefs.lang, key = to + "|" + text, cache = load(TR_KEY, {});
    $("trSrc").textContent = text; $("trOut").textContent = "…"; $("trSheet").hidden = false;
    if (cache[key]) { $("trOut").textContent = cache[key].t; return; }
    fetch("tr?q=" + encodeURIComponent(text) + "&to=" + encodeURIComponent(to)).then(function (r) { return r.json(); }).then(function (j) {
      if (j.error) throw new Error(j.error);
      if ($("trSrc").textContent !== text) return;
      $("trOut").textContent = j.text;
      cache[key] = { t: j.text, at: Date.now() };
      var keys = Object.keys(cache);
      if (keys.length > 400) keys.sort(function (a, b) { return cache[a].at - cache[b].at; }).slice(0, keys.length - 400).forEach(function (k) { delete cache[k]; });
      save(TR_KEY, cache);
    }).catch(function (e) {
      if ($("trSrc").textContent === text) $("trOut").textContent = "Couldn't translate: " + (e.message || "no connection") + ".";
    });
  }
  $("trClose").onclick = function () { $("trSheet").hidden = true; };

  function panelsClosed() { return $("fontPanel").hidden && $("bmPanel").hidden && $("trSheet").hidden; }
  function closePanels() { $("fontPanel").hidden = true; $("bmPanel").hidden = true; $("trSheet").hidden = true; $("trChip").hidden = true; }

  // ------------------------------------------------------- navigation --
  function closeReader() {
    savePos(); closePanels(); R.id = null; textEl.innerHTML = ""; R.paras = [];
    show("library"); renderLibrary();
  }
  $("backBtn").onclick = function () { if (history.state === "reader") history.back(); else closeReader(); };
  window.addEventListener("popstate", function () { if (current === "reader") closeReader(); });
  function route() { if (history.state === "reader") history.replaceState(null, ""); }

  // Android back button (called by the app shell); returns true if handled
  window.__back = function () {
    if (current !== "reader") return false;
    if (!panelsClosed()) { closePanels(); return true; }
    closeReader(); return true;
  };
  document.addEventListener("visibilitychange", function () { if (document.hidden) savePos(); });
  window.addEventListener("pagehide", savePos);

  // --------------------------------------------- attach your own file --
  // For works that aren't on Gutenberg: pick a .txt or .pdf; its text is kept in
  // the app and read like any other book (progress bar, bookmarks, resume).
  var picker = document.createElement("input");
  picker.type = "file"; picker.accept = "text/plain,application/pdf,.txt,.pdf"; picker.style.display = "none";
  document.body.appendChild(picker);
  var attachFor = null;
  function entryByUid(uid) { return LIB.entries.filter(function (e) { return e.uid === uid; })[0]; }
  function askAttach(uid) {
    var e = entryByUid(uid); if (!e) return;
    if (!confirm("“" + e.title.split(" / ")[0] + "” isn't on Project Gutenberg.\n\nAdd your own copy as a .txt or .pdf file?")) return;
    attachFor = uid; picker.value = ""; picker.click();
  }
  picker.onchange = function () {
    var f = picker.files && picker.files[0], uid = attachFor; attachFor = null;
    if (!f || !uid) return;
    var isPdf = /\.pdf$/i.test(f.name) || f.type === "application/pdf";
    toast(isPdf ? "Reading the PDF…" : "Reading the file…");
    readFile(f).then(function (buf) {
      return isPdf ? pdfToText(buf, function (i, n) { toast("Reading the PDF… page " + i + " / " + n); }) : decodeText(buf);
    }).then(function (text) {
      var body = stripBoilerplate(text);
      if (body.replace(/\s/g, "").length < 200)
        throw new Error(isPdf ? "this PDF has no text layer (it's probably scanned page images)" : "the file is empty");
      return textPut(uid, body).then(function () {
        USER[uid] = { name: f.name, kind: isPdf ? "PDF" : "file", at: Date.now() };
        save(USER_KEY, USER); buildIndex(); renderLibrary();
        toast("Added · tap the title to read");
      });
    }).catch(function (err) { alert("Couldn't add that file: " + err.message); });
  };
  function readFile(f) {
    return new Promise(function (res, rej) {
      var r = new FileReader();
      r.onload = function () { res(r.result); }; r.onerror = function () { rej(new Error("couldn't read the file")); };
      r.readAsArrayBuffer(f);
    });
  }
  function decodeText(buf) {
    var t = new TextDecoder("utf-8").decode(buf);
    var bad = (t.match(/\uFFFD/g) || []).length;
    if (bad > 20 && bad > t.length / 2000) t = new TextDecoder("windows-1252").decode(buf);   // old Windows files
    return t.replace(/^\uFEFF/, "");
  }
  function removeUserFile(uid) {
    delete USER[uid]; save(USER_KEY, USER);
    db().then(function (d) { if (d) try { d.transaction("texts", "readwrite").objectStore("texts").delete(uid); } catch (e) {} });
    var pos = load(POS_KEY, {}); delete pos[uid]; save(POS_KEY, pos);
    save(BM_KEY, bookmarks().filter(function (b) { return b.id !== uid; }));
    save(HL_KEY, highlights().filter(function (h) { return h.id !== uid; }));
    buildIndex();
  }

  // PDF -> plain text with pdf.js (bundled, loaded only when a PDF is added)
  var pdfLib = null;
  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script"); s.src = src;
      s.onload = res; s.onerror = function () { rej(new Error("couldn't load the PDF reader")); };
      document.head.appendChild(s);
    });
  }
  function loadPdfJs() {
    if (!pdfLib) pdfLib = loadScript("pdf/pdf.min.js").then(function () {
      var lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = "pdf/pdf.worker.min.js";
      return lib;
    });
    return pdfLib;
  }
  function pdfToText(buf, onPage) {
    return loadPdfJs().then(function (lib) {
      return lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
    }).then(function (doc) {
      var pages = [], i = 0;
      function next() {
        if (++i > doc.numPages) return pages.join("\n\n");
        return doc.getPage(i).then(function (pg) { return pg.getTextContent(); }).then(function (tc) {
          pages.push(pageText(tc.items)); onPage(i, doc.numPages); return next();
        });
      }
      return next();
    });
  }
  function pageText(items) {                 // rebuild lines, then paragraphs from the gaps between lines
    var lines = [], cur = null;
    items.forEach(function (it) {
      if (!("str" in it)) return;
      var y = it.transform[5], h = Math.abs(it.transform[3]) || it.height || 10;
      if (!cur || Math.abs(y - cur.y) > h * 0.5) { cur = { y: y, h: h, s: "" }; lines.push(cur); }
      cur.s += (cur.s && !/\s$/.test(cur.s) && it.str && !/^\s/.test(it.str) && it.transform[4] > (cur.x || 0) + 1 ? " " : "") + it.str;
      cur.x = it.transform[4] + (it.width || 0);
      if (it.hasEOL) cur = null;
    });
    lines = lines.map(function (l) { l.s = l.s.replace(/\s+/g, " ").trim(); return l; })
      .filter(function (l) { return l.s && !/^\d{1,4}$/.test(l.s); });          // drop bare page numbers
    var gaps = [];
    for (var k = 1; k < lines.length; k++) { var g = Math.abs(lines[k - 1].y - lines[k].y); if (g > 0) gaps.push(g); }
    gaps.sort(function (a, b) { return a - b; });
    var normal = gaps.length ? gaps[gaps.length >> 1] : 0, out = "";
    lines.forEach(function (l, k) {
      if (!k) { out = l.s; return; }
      var gap = Math.abs(lines[k - 1].y - l.y);
      if (normal && gap > normal * 1.45) out += "\n\n" + l.s;
      else if (/[a-z]-$/.test(out) && /^[a-z]/.test(l.s)) out = out.slice(0, -1) + l.s;   // re-join hyphenated words
      else out += "\n" + l.s;
    });
    return out;
  }

  // Android: import books from a folder (e.g. a copied gutenberg_books)
  if (window.Android && window.Android.importBooks) {
    var ib = document.createElement("button");
    ib.className = "txtbtn"; ib.id = "importBtn"; ib.textContent = "Import books";
    $("themeBtn").parentNode.insertBefore(ib, $("themeBtn"));
    ib.onclick = function () {
      alert("Copy your gutenberg_books folder to this phone (for example into Download), then pick that folder on the next screen. Books are copied into the app for offline reading.");
      ib.disabled = true; ib.textContent = "Choose folder…"; window.Android.importBooks();
    };
    window.__importProgress = function (n, total) { ib.textContent = "Importing " + n + " / " + total; };
    window.__importDone = function (ok, total) {
      ib.disabled = false; ib.textContent = "Import books";
      if (ok < 0) toast("This phone has no folder picker");
      else if (total < 0) toast("Cancelled");
      else if (!total) toast("No books found in that folder (looking for files like “Title — 1342.txt”)");
      else toast("Imported " + ok + " of " + total + " books · " + window.Android.importedCount() + " on this phone");
    };
  }

  // refresh the library (e.g. after editing essentials.txt): long-press the title
  var pressT;
  document.querySelector(".mark").addEventListener("pointerdown", function () {
    pressT = setTimeout(function () { if (confirm("Rebuild the library from the list and the Gutenberg catalogue?")) { localStorage.removeItem(LIB_KEY); setup(); } }, 900);
  });
  document.querySelector(".mark").addEventListener("pointerup", function () { clearTimeout(pressT); });

  setup();
})();
