import fs from 'node:fs';
import path from 'node:path';

/**
 * Configures native Android WindowInsets & theme bar styling inside MainActivity
 * and styles.xml so status bar / display cutout / navigation bar never overlap
 * WebView headers on Android 15/16 (HyperOS, OneUI, Pixel, etc.) regardless of
 * WebView version or CSS env(safe-area-inset-*) quirks.
 */
const androidRoot = path.join(process.cwd(), 'android', 'app', 'src', 'main');
const mainActivityPath = path.join(
  androidRoot,
  'java',
  'top',
  'daydot',
  'app',
  'MainActivity.java',
);
const valuesStylesPath = path.join(androidRoot, 'res', 'values', 'styles.xml');
const valuesNightDir = path.join(androidRoot, 'res', 'values-night');
const valuesNightStylesPath = path.join(valuesNightDir, 'styles.xml');

if (!fs.existsSync(mainActivityPath)) {
  console.error('MainActivity.java not found at', mainActivityPath);
  process.exit(1);
}

const mainActivitySource = `package top.daydot.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

public class MainActivity extends BridgeActivity {

    private View rootContent;
    private boolean swCleanupScheduled = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);

        rootContent = findViewById(android.R.id.content);
        if (rootContent != null) {
            boolean night =
                (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) ==
                Configuration.UI_MODE_NIGHT_YES;
            applyBarTheme(night, night ? "#111216" : "#F7F7F8");

            ViewCompat.setOnApplyWindowInsetsListener(rootContent, (v, windowInsets) -> {
                Insets bars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
                );
                Insets ime = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                boolean imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime());
                int bottom = imeVisible ? Math.max(bars.bottom, ime.bottom) : bars.bottom;
                v.setPadding(bars.left, bars.top, bars.right, bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(rootContent);
        }

        if (this.bridge != null && this.bridge.getWebView() != null) {
            WebView webView = this.bridge.getWebView();
            // Prevent stale WebView HTTP cache from serving old index.html after OTA switches
            webView.getSettings().setCacheMode(WebSettings.LOAD_NO_CACHE);
            webView.addJavascriptInterface(new DayDotNativeBridge(), "DayDotNative");
            // Defense-in-depth: unregister any legacy Workbox SW even if it served stale HTML
            if (!swCleanupScheduled) {
                swCleanupScheduled = true;
                webView.postDelayed(() -> clearLegacyServiceWorkers(webView), 500);
            }
        }
    }

    private void clearLegacyServiceWorkers(WebView webView) {
        if (isFinishing() || isDestroyed()) {
            return;
        }
        String script =
            "(function(){" +
            "if(!('serviceWorker' in navigator))return;" +
            "navigator.serviceWorker.getRegistrations().then(function(regs){" +
            "if(!regs||!regs.length)return;" +
            "Promise.all(regs.map(function(r){return r.unregister();})).then(function(){" +
            "var clearC=('caches' in window)" +
            "?caches.keys().then(function(ks){return Promise.all(ks.map(function(k){return caches.delete(k);}));})" +
            ":Promise.resolve();" +
            "clearC.finally(function(){" +
            "if(window.DayDotNative&&window.DayDotNative.hardReload){window.DayDotNative.hardReload();}" +
            "else{window.location.replace('/?_sw_reset='+Date.now());}" +
            "});" +
            "});" +
            "}).catch(function(){});" +
            "})();";
        webView.evaluateJavascript(script, null);
    }

    private void applyBarTheme(boolean isDark, String hexColor) {
        int bgColor;
        try {
            bgColor = Color.parseColor(hexColor);
        } catch (Exception ignored) {
            bgColor = isDark ? Color.parseColor("#111216") : Color.parseColor("#F7F7F8");
        }
        Window window = getWindow();
        View decor = window.getDecorView();
        decor.setBackgroundColor(bgColor);
        if (rootContent != null) {
            rootContent.setBackgroundColor(bgColor);
        }
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, decor);
        if (controller != null) {
            controller.setAppearanceLightStatusBars(!isDark);
            controller.setAppearanceLightNavigationBars(!isDark);
        }
    }

    private final class DayDotNativeBridge {
        @JavascriptInterface
        public void setSystemBarTheme(final boolean isDark, final String hexColor) {
            runOnUiThread(() -> applyBarTheme(isDark, hexColor));
        }

        @JavascriptInterface
        public void hardReload() {
            runOnUiThread(() -> {
                if (bridge != null && bridge.getWebView() != null) {
                    WebView wv = bridge.getWebView();
                    wv.clearCache(true);
                    wv.loadUrl(bridge.getAppUrl() + "/?_ota=" + System.currentTimeMillis());
                }
            });
        }

        @JavascriptInterface
        public String saveBackupFile(final String fileName, final String content) {
            try {
                String safeName = (fileName == null || fileName.trim().isEmpty())
                    ? "daydot-backup.json"
                    : fileName.trim().replaceAll("[^a-zA-Z0-9._-]", "_");
                byte[] bytes = (content == null ? "" : content).getBytes(StandardCharsets.UTF_8);

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, safeName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) {
                        throw new IllegalStateException("无法在下载目录创建文件");
                    }

                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) {
                            throw new IllegalStateException("无法打开文件输出流");
                        }
                        out.write(bytes);
                        out.flush();
                    } catch (Exception writeErr) {
                        resolver.delete(uri, null, null);
                        throw writeErr;
                    }

                    ContentValues done = new ContentValues();
                    done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(uri, done, null, null);

                    String actualName = safeName;
                    try (Cursor cursor = resolver.query(
                        uri,
                        new String[] { MediaStore.MediaColumns.DISPLAY_NAME },
                        null,
                        null,
                        null
                    )) {
                        if (cursor != null && cursor.moveToFirst()) {
                            String queried = cursor.getString(0);
                            if (queried != null && !queried.isEmpty()) {
                                actualName = queried;
                            }
                        }
                    }

                    return new JSONObject()
                        .put("ok", true)
                        .put("path", "Download/" + actualName)
                        .toString();
                } else {
                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null) {
                        dir = getFilesDir();
                    }
                    if (!dir.exists()) {
                        dir.mkdirs();
                    }
                    File target = new File(dir, safeName);
                    try (FileOutputStream out = new FileOutputStream(target)) {
                        out.write(bytes);
                        out.flush();
                    }
                    return new JSONObject()
                        .put("ok", true)
                        .put("path", target.getAbsolutePath())
                        .toString();
                }
            } catch (Exception e) {
                try {
                    return new JSONObject()
                        .put("ok", false)
                        .put("error", e.getMessage() != null ? e.getMessage() : e.getClass().getSimpleName())
                        .toString();
                } catch (Exception ignored) {
                    return "{\\"ok\\":false,\\"error\\":\\"export_failed\\"}";
                }
            }
        }
    }
}
`;

fs.writeFileSync(mainActivityPath, mainActivitySource, 'utf8');

if (fs.existsSync(valuesStylesPath)) {
  let styles = fs.readFileSync(valuesStylesPath, 'utf8');
  if (!styles.includes('android:windowBackground')) {
    styles = styles.replace(
      '<item name="android:background">@null</item>',
      '<item name="android:background">@null</item>\n        <item name="android:windowBackground">#F7F7F8</item>',
    );
    fs.writeFileSync(valuesStylesPath, styles, 'utf8');
  }
}

fs.mkdirSync(valuesNightDir, { recursive: true });
const nightStyles = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@null</item>
        <item name="android:windowBackground">#111216</item>
    </style>
</resources>
`;
fs.writeFileSync(valuesNightStylesPath, nightStyles, 'utf8');

console.log('Configured native Android WindowInsets & DayDotNative bar theme bridge.');
