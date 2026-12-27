package app.folio.editor;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import androidx.core.content.FileProvider;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * What the web screens can ask the phone to do. Only our own pages are ever
 * loaded in the WebView, so only they can call these.
 */
final class Bridge {
    private final MainActivity activity;
    private final Map<Integer, Outgoing> files = new HashMap<>();
    private int next = 1;

    private static final class Outgoing {
        final File file;
        final String mime;

        Outgoing(File file, String mime) {
            this.file = file;
            this.mime = mime;
        }
    }

    Bridge(MainActivity activity) {
        this.activity = activity;
    }

    /** Starts a file that will arrive in pieces. */
    @JavascriptInterface
    public synchronized int beginFile(String name, String mime) {
        int id = next++;
        File folder = new File(activity.getCacheDir(), "outgoing/" + id);
        deleteContents(folder);
        folder.mkdirs();
        String safe = name.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
        if (safe.isEmpty() || safe.startsWith(".")) safe = "document" + safe;
        int semicolon = mime.indexOf(';');
        files.put(id, new Outgoing(new File(folder, safe), semicolon < 0 ? mime : mime.substring(0, semicolon)));
        return id;
    }

    @JavascriptInterface
    public synchronized boolean appendFile(int id, String base64) {
        Outgoing out = files.get(id);
        if (out == null) return false;
        try (OutputStream stream = new FileOutputStream(out.file, true)) {
            stream.write(Base64.decode(base64, Base64.DEFAULT));
            return true;
        } catch (IOException | IllegalArgumentException e) {
            return false;
        }
    }

    /** Puts the file in the phone's Downloads, in a Folio folder. */
    @JavascriptInterface
    public synchronized boolean saveFile(int id) {
        Outgoing out = files.remove(id);
        if (out == null) return false;
        // Android 9 and older need a storage permission to write to Downloads;
        // offer the share menu instead of asking for it.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return send(out);
        ContentResolver resolver = activity.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, out.file.getName());
        values.put(MediaStore.MediaColumns.MIME_TYPE, out.mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Folio");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
        if (uri == null) return false;
        try (InputStream in = new FileInputStream(out.file); OutputStream stream = resolver.openOutputStream(uri)) {
            if (stream == null) throw new IOException("No stream");
            AppFiles.copy(in, stream);
        } catch (IOException e) {
            resolver.delete(uri, null, null);
            return false;
        }
        values.clear();
        values.put(MediaStore.MediaColumns.IS_PENDING, 0);
        resolver.update(uri, values, null, null);
        out.file.delete();
        return true;
    }

    @JavascriptInterface
    public synchronized boolean shareFile(int id) {
        Outgoing out = files.remove(id);
        return out != null && send(out);
    }

    private boolean send(Outgoing out) {
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".files", out.file);
        Intent intent = new Intent(Intent.ACTION_SEND)
                .setType(out.mime)
                .putExtra(Intent.EXTRA_STREAM, uri)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        intent.setClipData(ClipData.newRawUri(out.file.getName(), uri));
        activity.runOnUiThread(() -> activity.startActivity(Intent.createChooser(intent, null)));
        return true;
    }

    @JavascriptInterface
    public void scan() {
        activity.runOnUiThread(activity::scan);
    }

    @JavascriptInterface
    public String takeIncoming() {
        return activity.takeIncoming();
    }

    @JavascriptInterface
    public void setDark(boolean dark) {
        activity.runOnUiThread(() -> activity.setDark(dark));
    }

    static void deleteContents(File folder) {
        File[] inside = folder.listFiles();
        if (inside == null) return;
        for (File f : inside) {
            deleteContents(f);
            f.delete();
        }
    }
}
