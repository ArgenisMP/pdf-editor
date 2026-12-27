package app.folio.editor;

import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.webkit.WebResourceResponse;

import androidx.webkit.WebViewAssetLoader;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Serves the app's own files to the WebView, and keeps the copies of files that
 * other apps or the scanner hand to us.
 */
final class AppFiles {
    /** A made-up https address that never leaves the phone. */
    static final String ORIGIN = "https://appassets.androidplatform.net";
    static final String START = ORIGIN + "/web/index.html";

    private final Context context;
    private final File incoming;

    AppFiles(Context context) {
        this.context = context;
        incoming = new File(context.getCacheDir(), "incoming");
    }

    WebViewAssetLoader loader() {
        return new WebViewAssetLoader.Builder()
                .addPathHandler("/web/", this::asset)
                .addPathHandler("/incoming/", this::received)
                .build();
    }

    // The stock asset handler doesn't know .mjs or .wasm, and scripts served
    // with the wrong type are refused.
    private static String type(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".wasm")) return "application/wasm";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".ttf")) return "font/ttf";
        if (p.endsWith(".pdf")) return "application/pdf";
        return "application/octet-stream";
    }

    private WebResourceResponse asset(String path) {
        try {
            InputStream stream = context.getAssets().open("web/" + path);
            return new WebResourceResponse(type(path), null, stream);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, null);
        }
    }

    private WebResourceResponse received(String path) {
        try {
            File file = new File(incoming, path);
            // Only files inside our own folder, whatever the address says.
            if (!file.getCanonicalPath().startsWith(incoming.getCanonicalPath() + File.separator)) return null;
            return new WebResourceResponse(type(path), null, new FileInputStream(file));
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", null, null);
        }
    }

    /** Copies what another app points at into our cache, and describes the copies. */
    JSONArray keep(List<Uri> uris) {
        JSONArray list = new JSONArray();
        for (Uri uri : uris) {
            try {
                String mime = context.getContentResolver().getType(uri);
                if (mime == null) mime = type(String.valueOf(uri.getLastPathSegment()));
                String name = displayName(uri, mime);
                String stored = UUID.randomUUID().toString() + extension(mime);
                incoming.mkdirs();
                try (InputStream in = context.getContentResolver().openInputStream(uri);
                     OutputStream out = new FileOutputStream(new File(incoming, stored))) {
                    if (in == null) continue;
                    copy(in, out);
                }
                list.put(new JSONObject().put("url", "/incoming/" + stored).put("name", name).put("type", mime));
            } catch (IOException | SecurityException | JSONException e) {
                // One unreadable file shouldn't stop the others.
            }
        }
        return list;
    }

    static List<Uri> urisOf(Intent intent) {
        List<Uri> uris = new ArrayList<>();
        if (intent == null) return uris;
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action) && intent.getData() != null) {
            uris.add(intent.getData());
        } else if (Intent.ACTION_SEND.equals(action)) {
            Uri one = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (one != null) uris.add(one);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> many = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (many != null) uris.addAll(many);
        }
        // Never follow a path into our own private files on another app's say-so.
        uris.removeIf(u -> !"content".equals(u.getScheme()) || String.valueOf(u.getAuthority()).startsWith("app.folio.editor"));
        return uris;
    }

    /** Old copies are only needed until the app has read them. */
    void clean() {
        File[] files = incoming.listFiles();
        if (files == null) return;
        long old = System.currentTimeMillis() - 60 * 60 * 1000;
        for (File f : files) if (f.lastModified() < old) f.delete();
    }

    private String displayName(Uri uri, String mime) {
        try (Cursor c = context.getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst() && c.getString(0) != null) return c.getString(0);
        } catch (RuntimeException e) {
            // Some providers can't be queried; a made-up name will do.
        }
        return "document" + extension(mime);
    }

    static String extension(String mime) {
        if (mime.equals("application/pdf")) return ".pdf";
        if (mime.equals("image/png")) return ".png";
        if (mime.equals("image/webp")) return ".webp";
        if (mime.startsWith("image/")) return ".jpg";
        return "";
    }

    static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] buffer = new byte[64 * 1024];
        for (int n; (n = in.read(buffer)) > 0; ) out.write(buffer, 0, n);
    }
}
