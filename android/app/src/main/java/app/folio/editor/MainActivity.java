package app.folio.editor;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.IntentSenderRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.webkit.WebViewAssetLoader;

import com.google.mlkit.vision.documentscanner.GmsDocumentScannerOptions;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanning;
import com.google.mlkit.vision.documentscanner.GmsDocumentScanningResult;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends ComponentActivity {
    private AppFiles appFiles;
    private WebView web;
    private FrameLayout frame;

    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraPhoto;
    private File cameraFile;
    private JSONArray waiting = new JSONArray(); // files sent here, not yet collected

    private ActivityResultLauncher<Intent> chooser;
    private ActivityResultLauncher<IntentSenderRequest> scanner;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        appFiles = new AppFiles(this);
        appFiles.clean();

        chooser = registerForActivityResult(new ActivityResultContracts.StartActivityForResult(),
                result -> chosen(result.getResultCode(), result.getData()));
        scanner = registerForActivityResult(new ActivityResultContracts.StartIntentSenderForResult(),
                result -> scanned(result.getResultCode(), result.getData()));

        // Draw behind the system bars and pad by their size, the same on every
        // Android version (Android 15 insists on it).
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        frame = new FrameLayout(this);
        setContentView(frame);
        ViewCompat.setOnApplyWindowInsetsListener(frame, (view, insets) -> {
            Insets bars = insets.getInsets(WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout() | WindowInsetsCompat.Type.ime());
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            return WindowInsetsCompat.CONSUMED;
        });
        setDark((getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES);

        keep(getIntent(), state);
        start();

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                // The web screens record each sheet and page view in history.
                if (web.canGoBack()) web.goBack();
                else moveTaskToBack(true);
            }
        });
    }

    private void start() {
        // Lets a developer inspect the screens, in debug builds only.
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) WebView.setWebContentsDebuggingEnabled(true);
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(true); // for files picked in the file chooser
        settings.setTextZoom(100);
        settings.setSupportZoom(false);
        web.addJavascriptInterface(new Bridge(this), "FolioNative");

        WebViewAssetLoader loader = appFiles.loader();
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return loader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (url.toString().startsWith(AppFiles.ORIGIN + "/")) return false;
                // Anything else belongs in the browser, away from the bridge.
                if ("https".equals(url.getScheme())) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, url));
                    } catch (ActivityNotFoundException e) {
                        // No browser: nothing to do.
                    }
                }
                return true;
            }

            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                // Android reclaimed the page (low memory). Rebuild it; the
                // document and any unfinished scan are restored from storage.
                frame.removeView(web);
                web.destroy();
                start();
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                return choose(callback, params);
            }
        });
        frame.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.loadUrl(AppFiles.START);
    }

    @Override
    protected void onDestroy() {
        // Android can rebuild the screen (a system update, a theme change);
        // release the old page or each rebuild keeps another copy in memory.
        frame.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    // ---------------- picking files and taking photos ----------------

    private boolean choose(ValueCallback<Uri[]> callback, WebChromeClient.FileChooserParams params) {
        if (fileCallback != null) fileCallback.onReceiveValue(null);
        fileCallback = callback;
        cameraPhoto = null;
        Intent intent;
        if (params.isCaptureEnabled()) {
            File folder = new File(getCacheDir(), "camera");
            folder.mkdirs();
            cameraFile = new File(folder, "photo-" + System.currentTimeMillis() + ".jpg");
            cameraPhoto = FileProvider.getUriForFile(this, getPackageName() + ".files", cameraFile);
            intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE)
                    .putExtra(MediaStore.EXTRA_OUTPUT, cameraPhoto)
                    .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } else {
            List<String> types = new ArrayList<>();
            for (String accept : params.getAcceptTypes()) {
                for (String type : accept.split(",")) if (type.contains("/")) types.add(type.trim());
            }
            intent = new Intent(Intent.ACTION_GET_CONTENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(types.size() == 1 ? types.get(0) : "*/*")
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE);
            if (types.size() > 1) intent.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        }
        try {
            chooser.launch(intent);
        } catch (ActivityNotFoundException e) {
            fileCallback.onReceiveValue(null);
            fileCallback = null;
        }
        return true;
    }

    private void chosen(int resultCode, Intent data) {
        if (fileCallback == null) return;
        Uri[] result = null;
        if (resultCode == RESULT_OK) {
            if (cameraPhoto != null && cameraFile.length() > 0) {
                result = new Uri[]{cameraPhoto};
            } else if (data != null && data.getClipData() != null) {
                result = new Uri[data.getClipData().getItemCount()];
                for (int i = 0; i < result.length; i++) result[i] = data.getClipData().getItemAt(i).getUri();
            } else if (data != null && data.getData() != null) {
                result = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(result);
        fileCallback = null;
    }

    // ---------------- the phone's document scanner ----------------

    void scan() {
        GmsDocumentScannerOptions options = new GmsDocumentScannerOptions.Builder()
                .setScannerMode(GmsDocumentScannerOptions.SCANNER_MODE_FULL)
                .setResultFormats(GmsDocumentScannerOptions.RESULT_FORMAT_JPEG)
                .setGalleryImportAllowed(true)
                .build();
        GmsDocumentScanning.getClient(options)
                .getStartScanIntent(this)
                .addOnSuccessListener(sender -> scanner.launch(new IntentSenderRequest.Builder(sender).build()))
                // No Google Play services (or too little memory): use our own.
                .addOnFailureListener(e -> report("{\"unavailable\":true}", new JSONArray()));
    }

    private void scanned(int resultCode, Intent data) {
        List<Uri> pages = new ArrayList<>();
        if (resultCode == RESULT_OK) {
            GmsDocumentScanningResult result = GmsDocumentScanningResult.fromActivityResultIntent(data);
            if (result != null && result.getPages() != null) {
                for (GmsDocumentScanningResult.Page page : result.getPages()) pages.add(page.getImageUri());
            }
        }
        JSONArray files = appFiles.keep(pages);
        try {
            report(new JSONObject().put("files", files).toString(), files);
        } catch (JSONException e) {
            report("{\"files\":[]}", new JSONArray());
        }
    }

    private void report(String json, JSONArray files) {
        String script = "window.folioNative ? (window.folioNative.scanned(" + JSONObject.quote(json) + "), true) : false";
        web.evaluateJavascript(script, heard -> {
            // The app was closed while the scanner was open and the screens
            // aren't back yet: they'll collect the pages when they load.
            if (!"true".equals(heard)) queue(files);
        });
    }

    private synchronized void queue(JSONArray files) {
        for (int i = 0; i < files.length(); i++) waiting.put(files.opt(i));
    }

    // ---------------- files sent from other apps ----------------

    private void keep(Intent intent, Bundle state) {
        // A restored activity gets its old intent again; those files are already in.
        if (state != null || intent == null || (intent.getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return;
        queue(appFiles.keep(AppFiles.urisOf(intent)));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        keep(intent, null);
        if (waiting.length() > 0) web.evaluateJavascript("window.folioNative && window.folioNative.incoming()", null);
    }

    synchronized String takeIncoming() {
        String list = waiting.toString();
        waiting = new JSONArray();
        return list;
    }

    // ---------------- looks ----------------

    void setDark(boolean dark) {
        int paper = Color.parseColor(dark ? "#17150F" : "#FAF7F2");
        frame.setBackgroundColor(paper);
        getWindow().setStatusBarColor(paper);
        getWindow().setNavigationBarColor(paper);
        WindowInsetsControllerCompat bars = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        bars.setAppearanceLightStatusBars(!dark);
        bars.setAppearanceLightNavigationBars(!dark);
    }
}
