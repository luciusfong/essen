package com.wabi.essentials;

import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.GZIPInputStream;

/**
 * Essentials reader — Android shell.
 *
 * Shows the bundled web app (assets/www) in a WebView at https://app.local/ and
 * answers the same URLs the desktop server does:
 *   gb/catalog    Project Gutenberg's catalogue (gzipped copy, cached a week)
 *   gb/text/ID    a book: imported copy first, otherwise fetched from Gutenberg
 * Books are imported from a folder the user picks (e.g. a copied gutenberg_books).
 */
public class MainActivity extends Activity {
    private static final String HOST = "app.local";
    private static final int PICK_FOLDER = 7;
    private static final int PICK_FILE = 8;
    private ValueCallback<Uri[]> fileCallback;
    private static final long WEEK = 7L * 24 * 3600 * 1000;
    private static final String UA = "Mozilla/5.0 (EssentialsReader; personal use)";
    private static final String[] CATALOG_URLS = {
        "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz",
        "https://gutenberg.pglaf.org/cache/epub/feeds/pg_catalog.csv.gz",
        "https://aleph.gutenberg.org/cache/epub/feeds/pg_catalog.csv.gz",
        "https://www.gutenberg.org/cache/epub/feeds/pg_catalog.csv",
    };
    private static final String[] TEXT_URLS = {
        "https://www.gutenberg.org/cache/epub/%1$s/pg%1$s.txt",
        "https://www.gutenberg.org/ebooks/%1$s.txt.utf-8",
        "https://www.gutenberg.org/files/%1$s/%1$s-0.txt",
        "https://www.gutenberg.org/files/%1$s/%1$s.txt",
    };
    private static final Pattern BOOK_FILE = Pattern.compile("(\\d+)\\.txt$", Pattern.CASE_INSENSITIVE);

    private WebView web;
    private File booksDir;
    private final Object catalogLock = new Object();

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        booksDir = new File(getFilesDir(), "books");
        booksDir.mkdirs();

        Window w = getWindow();
        w.setStatusBarColor(Color.rgb(0xf3, 0xef, 0xe6));
        w.getDecorView().setSystemUiVisibility(android.view.View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);

        web = new WebView(this);
        web.setBackgroundColor(Color.rgb(0xf3, 0xef, 0xe6));
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setTextZoom(100);
        s.setMediaPlaybackRequiresUserGesture(true);
        web.addJavascriptInterface(new Bridge(), "Android");
        // lets the page's "add your own .txt / .pdf" button open the system file picker
        web.setWebChromeClient(new android.webkit.WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = callback;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                i.putExtra(Intent.EXTRA_MIME_TYPES, new String[]{"text/plain", "application/pdf", "application/octet-stream"});
                try {
                    startActivityForResult(i, PICK_FILE);
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (!HOST.equals(u.getHost())) return null;
                if ("/tr".equals(u.getPath())) return translate(u.getQueryParameter("q"), u.getQueryParameter("to"));
                return serve(u.getPath() == null ? "/" : u.getPath());
            }

            @Override
            @SuppressWarnings("deprecation")
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                Uri u = Uri.parse(url);
                if (HOST.equals(u.getHost())) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true;
            }
        });
        // Android 15+ draws apps edge to edge: keep the page clear of the status
        // and navigation bars by letting the container take the system insets.
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        root.setBackgroundColor(Color.rgb(0xf3, 0xef, 0xe6));
        root.setFitsSystemWindows(true);
        root.addView(web, new android.widget.FrameLayout.LayoutParams(
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT,
                android.widget.FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);
        if (state != null) web.restoreState(state);
        else web.loadUrl("https://" + HOST + "/index.html");
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("window.__back ? window.__back() : false", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String handled) {
                if (!"true".equals(handled)) MainActivity.super.onBackPressed();
            }
        });
    }

    // ------------------------------------------------------------- serving
    // selected text -> MyMemory (free, no key) -> {"text": "..."} or {"error": "..."}
    private WebResourceResponse translate(String q, String to) {
        String out;
        try {
            if (q == null || q.trim().isEmpty() || q.length() > 500 || to == null || !to.matches("[A-Za-z-]{2,10}"))
                throw new IOException("nothing to translate");
            String url = "https://api.mymemory.translated.net/get?q=" + java.net.URLEncoder.encode(q.trim(), "UTF-8")
                    + "&langpair=" + java.net.URLEncoder.encode("en|" + to, "UTF-8");
            byte[] b = download(url);
            if (b == null) throw new IOException("translation service unavailable");
            org.json.JSONObject j = new org.json.JSONObject(new String(b, "UTF-8"));
            String t = j.optJSONObject("responseData") == null ? "" : j.optJSONObject("responseData").optString("translatedText", "");
            if (j.optInt("responseStatus", 200) != 200 || t.isEmpty() || t.startsWith("MYMEMORY WARNING"))
                throw new IOException(t.startsWith("MYMEMORY WARNING") ? "daily free translation limit reached" : "no translation");
            out = new org.json.JSONObject().put("text", t).toString();
        } catch (Exception e) {
            try { out = new org.json.JSONObject().put("error", String.valueOf(e.getMessage())).toString(); }
            catch (org.json.JSONException x) { out = "{\"error\":\"failed\"}"; }
        }
        try {
            return stream("application/json", new ByteArrayInputStream(out.getBytes("UTF-8")), false);
        } catch (java.io.UnsupportedEncodingException e) {
            return error(500, "utf-8");
        }
    }

    private WebResourceResponse serve(String path) {
        try {
            if (path.equals("/gb/catalog")) {
                return stream("text/csv", new FileInputStream(catalog()), false);
            }
            if (path.startsWith("/gb/text/")) {
                String id = path.substring("/gb/text/".length());
                if (!id.matches("\\d+")) return error(400, "bad id");
                File local = new File(booksDir, id + ".txt");
                if (local.exists()) return stream("text/plain", new FileInputStream(local), true);
                for (String tpl : TEXT_URLS) {
                    try {
                        byte[] b = download(String.format(tpl, id));
                        if (b != null && b.length > 500) return stream("text/plain", new ByteArrayInputStream(b), false);
                    } catch (IOException tryNext) {
                    }
                }
                return error(404, "no plain-text file for this book");
            }
            String name = path.equals("/") ? "index.html" : path.substring(1);
            if (name.contains("..")) return error(404, "not found");
            InputStream in = getAssets().open("www/" + name);
            return stream(mime(name), in, false);
        } catch (IOException e) {
            return error(502, String.valueOf(e.getMessage()));
        }
    }

    private static String mime(String name) {
        if (name.endsWith(".html")) return "text/html";
        if (name.endsWith(".js")) return "application/javascript";
        if (name.endsWith(".css")) return "text/css";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".svg")) return "image/svg+xml";
        return "text/plain";
    }

    private static WebResourceResponse stream(String mime, InputStream in, boolean local) {
        WebResourceResponse r = new WebResourceResponse(mime, "utf-8", in);
        Map<String, String> h = new HashMap<String, String>();
        h.put("Cache-Control", "no-cache");
        h.put("Access-Control-Allow-Origin", "*");
        h.put("Access-Control-Expose-Headers", "X-Source");
        if (local) h.put("X-Source", "local");
        r.setStatusCodeAndReasonPhrase(200, "OK");
        r.setResponseHeaders(h);
        return r;
    }

    private static WebResourceResponse error(int code, String msg) {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8",
                new ByteArrayInputStream(msg.getBytes()));
        r.setStatusCodeAndReasonPhrase(code, code == 404 ? "Not Found" : "Error");
        return r;
    }

    private File catalog() throws IOException {
        synchronized (catalogLock) {
            File f = new File(getFilesDir(), "pg_catalog.csv");
            if (f.exists() && System.currentTimeMillis() - f.lastModified() < WEEK) return f;
            for (String url : CATALOG_URLS) {
                try {
                    byte[] b = download(url);
                    if (b == null || b.length < 1000) continue;
                    if ((b[0] & 0xff) == 0x1f && (b[1] & 0xff) == 0x8b) b = gunzip(b);
                    String head = new String(b, 0, Math.min(40, b.length), "UTF-8").replace("﻿", "");
                    if (!head.startsWith("Text#")) continue;
                    File tmp = new File(getFilesDir(), "pg_catalog.tmp");
                    FileOutputStream o = new FileOutputStream(tmp);
                    o.write(b);
                    o.close();
                    if (!tmp.renameTo(f)) throw new IOException("could not save the catalogue");
                    return f;
                } catch (IOException ignored) {
                }
            }
            if (f.exists()) return f;          // stale copy beats nothing
            throw new IOException("could not download the Gutenberg catalogue");
        }
    }

    private static byte[] download(String url) throws IOException {
        for (int hop = 0; hop < 5; hop++) {
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestProperty("User-Agent", UA);
            c.setConnectTimeout(20000);
            c.setReadTimeout(120000);
            c.setInstanceFollowRedirects(false);
            int code = c.getResponseCode();
            if (code >= 300 && code < 400 && c.getHeaderField("Location") != null) {
                url = new URL(new URL(url), c.getHeaderField("Location")).toString();   // http<->https hops too
                c.disconnect();
                continue;
            }
            if (code == 404) { c.disconnect(); return null; }
            if (code != 200) { c.disconnect(); throw new IOException("HTTP " + code); }
            InputStream in = c.getInputStream();
            try { return readAll(in); } finally { in.close(); c.disconnect(); }
        }
        throw new IOException("too many redirects");
    }

    private static byte[] gunzip(byte[] b) throws IOException {
        GZIPInputStream in = new GZIPInputStream(new ByteArrayInputStream(b));
        try { return readAll(in); } finally { in.close(); }
    }

    private static byte[] readAll(InputStream in) throws IOException {
        ByteArrayOutputStream o = new ByteArrayOutputStream(1 << 16);
        byte[] buf = new byte[1 << 16];
        int n;
        while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
        return o.toByteArray();
    }

    // -------------------------------------------------------------- import
    private class Bridge {
        @JavascriptInterface
        public void importBooks() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    try { startActivityForResult(i, PICK_FOLDER); }
                    catch (Exception e) { js("window.__importDone && window.__importDone(-1, 0)"); }
                }
            });
        }

        @JavascriptInterface
        public int importedCount() {
            String[] names = booksDir.list();
            return names == null ? 0 : names.length;
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_FILE) {
            Uri[] picked = (result == RESULT_OK && data != null && data.getData() != null) ? new Uri[]{data.getData()} : null;
            if (fileCallback != null) fileCallback.onReceiveValue(picked);
            fileCallback = null;
            return;
        }
        if (request != PICK_FOLDER) return;
        if (result != RESULT_OK || data == null || data.getData() == null) {
            js("window.__importDone && window.__importDone(0, -1)");
            return;
        }
        final Uri tree = data.getData();
        new Thread(new Runnable() {
            @Override
            public void run() { copyFolder(tree); }
        }).start();
    }

    private void copyFolder(Uri tree) {
        java.util.List<String[]> files = new java.util.ArrayList<String[]>();   // {docId, bookId}
        collect(tree, DocumentsContract.getTreeDocumentId(tree), files, 0);
        int done = 0, failed = 0, total = files.size();
        for (String[] f : files) {
            try {
                InputStream in = getContentResolver().openInputStream(
                        DocumentsContract.buildDocumentUriUsingTree(tree, f[0]));
                File tmp = new File(booksDir, f[1] + ".tmp");
                OutputStream out = new FileOutputStream(tmp);
                byte[] buf = new byte[1 << 16];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                out.close();
                in.close();
                if (!tmp.renameTo(new File(booksDir, f[1] + ".txt"))) failed++;
            } catch (Exception e) {
                failed++;
            }
            done++;
            if (done % 10 == 0 || done == total) js("window.__importProgress && window.__importProgress(" + done + "," + total + ")");
        }
        js("window.__importDone && window.__importDone(" + (done - failed) + "," + total + ")");
    }

    private void collect(Uri tree, String docId, java.util.List<String[]> out, int depth) {
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, docId);
        Cursor c = null;
        try {
            c = getContentResolver().query(children, new String[]{
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE}, null, null, null);
            while (c != null && c.moveToNext()) {
                String id = c.getString(0), name = c.getString(1), type = c.getString(2);
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(type)) {
                    if (depth < 2) collect(tree, id, out, depth + 1);
                    continue;
                }
                if (name == null) continue;
                Matcher m = BOOK_FILE.matcher(name);          // "Title — 1342.txt"
                if (m.find()) out.add(new String[]{id, m.group(1)});
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
    }

    private void js(final String code) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() { web.evaluateJavascript(code, null); }
        });
    }
}
