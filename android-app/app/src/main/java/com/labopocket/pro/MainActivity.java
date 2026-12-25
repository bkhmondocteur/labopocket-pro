package com.labopocket.pro;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.nfc.NfcAdapter;
import android.nfc.cardemulation.CardEmulation;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.DownloadListener;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

public class MainActivity extends Activity {

    private static final String LOCAL_HOST = "labopocket.local";
    private static final String START_URL = "https://" + LOCAL_HOST + "/index.html";
    private static final int REQ_FILE_CHOOSER = 1001;
    private static final int REQ_CAMERA_PERMISSION = 1002;
    private static final int REQ_UNKNOWN_SOURCES = 1003;
    private static final int REQ_BACKUP_TREE = 1004;
    private static final String BACKUP_PREFS = "lp_backup_prefs";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingPermissionRequest;
    private File pendingInstallApkFile;
    private String pendingBackupTenantKey = "default";
    private boolean nfcTransferActive = false;
    private long lastBackPressMs = 0L;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);

        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && LOCAL_HOST.equalsIgnoreCase(uri.getHost())) {
                    return serveLocalAsset(uri.getPath());
                }
                return super.shouldInterceptRequest(view, request);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                if (LOCAL_HOST.equalsIgnoreCase(uri.getHost())) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    return true;
                } catch (Exception e) {
                    return false;
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> handleWebPermissionRequest(request));
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams fileChooserParams
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    startActivityForResult(Intent.createChooser(intent, "Sélectionner un fichier"), REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimeType, long contentLength) {
                if (url != null && url.toLowerCase(Locale.ROOT).contains(".apk")) {
                    new AndroidBridge().downloadAndInstallApk(url, BuildConfig.VERSION_NAME);
                } else if (url != null) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) {
                    }
                }
            }
        });

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(START_URL);
        }
    }

    private WebResourceResponse serveLocalAsset(String rawPath) {
        String relPath = (rawPath == null || rawPath.isEmpty() || "/".equals(rawPath)) ? "index.html" : rawPath;
        if (relPath.startsWith("/")) {
            relPath = relPath.substring(1);
        }
        if (relPath.contains("..")) {
            return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null,
                    new ByteArrayInputStream("Forbidden".getBytes(StandardCharsets.UTF_8)));
        }

        String assetPath = "public/" + relPath;
        try {
            InputStream stream = getAssets().open(assetPath);
            String mime = detectMimeType(relPath);
            String encoding = mime.startsWith("image/") ? null : "utf-8";
            return new WebResourceResponse(mime, encoding, stream);
        } catch (IOException e) {
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null,
                    new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8)));
        }
    }

    private String detectMimeType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith("manifest.json") || lower.endsWith(".webmanifest")) return "application/manifest+json";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    private void handleWebPermissionRequest(PermissionRequest request) {
        boolean needsCamera = false;
        for (String res : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                needsCamera = true;
                break;
            }
        }
        if (!needsCamera) {
            request.grant(request.getResources());
            return;
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
            request.grant(request.getResources());
        } else {
            if (pendingPermissionRequest != null) {
                pendingPermissionRequest.deny();
            }
            pendingPermissionRequest = request;
            requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA_PERMISSION);
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA_PERMISSION && pendingPermissionRequest != null) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                pendingPermissionRequest.grant(pendingPermissionRequest.getResources());
            } else {
                pendingPermissionRequest.deny();
            }
            pendingPermissionRequest = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
        } else if (requestCode == REQ_UNKNOWN_SOURCES && pendingInstallApkFile != null) {
            File apk = pendingInstallApkFile;
            pendingInstallApkFile = null;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls()) {
                launchApkInstaller(apk);
            }
        } else if (requestCode == REQ_BACKUP_TREE) {
            String tKey = pendingBackupTenantKey != null ? pendingBackupTenantKey : "default";
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                Uri treeUri = data.getData();
                try {
                    final int takeFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
                    getContentResolver().takePersistableUriPermission(treeUri, takeFlags);
                } catch (Exception ignored) {
                }
                SharedPreferences prefs = getSharedPreferences(BACKUP_PREFS, MODE_PRIVATE);
                prefs.edit().putString("tree_" + tKey, treeUri.toString()).apply();
                String dirName = resolveTreeDisplayName(treeUri);
                evalJs("window.onAndroidBackupDirSelected && window.onAndroidBackupDirSelected(true, " +
                        JSONObject.quote(dirName) + ", null);");
            } else {
                evalJs("window.onAndroidBackupDirSelected && window.onAndroidBackupDirSelected(false, null, " +
                        JSONObject.quote("Sélection du dossier annulée.") + ");");
            }
        }
    }

    private String sanitizeTenantKey(String tenantKey) {
        if (tenantKey == null || tenantKey.trim().isEmpty()) return "default";
        return tenantKey.replaceAll("[^a-zA-Z0-9_-]", "_");
    }

    private Uri getSavedBackupTreeUri(String tenantKey) {
        SharedPreferences prefs = getSharedPreferences(BACKUP_PREFS, MODE_PRIVATE);
        String raw = prefs.getString("tree_" + sanitizeTenantKey(tenantKey), null);
        if (raw == null || raw.isEmpty()) return null;
        try {
            return Uri.parse(raw);
        } catch (Exception e) {
            return null;
        }
    }

    private String resolveTreeDisplayName(Uri treeUri) {
        try {
            String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
            Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId);
            try (Cursor c = getContentResolver().query(
                    docUri,
                    new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME},
                    null, null, null)) {
                if (c != null && c.moveToFirst()) {
                    String name = c.getString(0);
                    if (name != null && !name.trim().isEmpty()) return name.trim();
                }
            }
            if (treeDocId != null && treeDocId.contains(":")) {
                String tail = treeDocId.substring(treeDocId.indexOf(':') + 1);
                if (!tail.isEmpty()) return tail;
            }
        } catch (Exception ignored) {
        }
        return "Dossier sélectionné";
    }

    private static class BackupFileMeta {
        final String docId;
        final String name;
        final long sizeBytes;
        final long lastModified;

        BackupFileMeta(String docId, String name, long sizeBytes, long lastModified) {
            this.docId = docId;
            this.name = name;
            this.sizeBytes = sizeBytes;
            this.lastModified = lastModified;
        }
    }

    private List<BackupFileMeta> queryBackupChildren(Uri treeUri) {
        List<BackupFileMeta> out = new ArrayList<>();
        String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
        Uri childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, treeDocId);
        String[] projection = new String[]{
                DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                DocumentsContract.Document.COLUMN_MIME_TYPE,
                DocumentsContract.Document.COLUMN_SIZE,
                DocumentsContract.Document.COLUMN_LAST_MODIFIED
        };
        try (Cursor c = getContentResolver().query(childrenUri, projection, null, null, null)) {
            if (c != null) {
                while (c.moveToNext()) {
                    String docId = c.getString(0);
                    String name = c.getString(1);
                    String mime = c.getString(2);
                    long size = c.isNull(3) ? 0L : c.getLong(3);
                    long mod = c.isNull(4) ? 0L : c.getLong(4);
                    if (DocumentsContract.Document.MIME_TYPE_DIR.equals(mime)) continue;
                    if (name != null && name.toLowerCase(Locale.ROOT).endsWith(".json")) {
                        out.add(new BackupFileMeta(docId, name, size, mod));
                    }
                }
            }
        } catch (Exception ignored) {
        }
        Collections.sort(out, new Comparator<BackupFileMeta>() {
            @Override
            public int compare(BackupFileMeta a, BackupFileMeta b) {
                int cmp = Long.compare(b.lastModified, a.lastModified);
                return cmp != 0 ? cmp : b.name.compareTo(a.name);
            }
        });
        return out;
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (pendingInstallApkFile != null
                && (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getPackageManager().canRequestPackageInstalls())) {
            File apk = pendingInstallApkFile;
            pendingInstallApkFile = null;
            launchApkInstaller(apk);
        }
        if (nfcTransferActive) {
            setPreferredNfcService(true);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (nfcTransferActive) {
            setPreferredNfcService(false);
        }
    }

    private void setPreferredNfcService(boolean enable) {
        try {
            NfcAdapter adapter = NfcAdapter.getDefaultAdapter(this);
            if (adapter == null) return;
            CardEmulation ce = CardEmulation.getInstance(adapter);
            if (ce == null) return;
            if (enable) {
                ce.setPreferredService(this, new ComponentName(this, NfcRemiseService.class));
            } else {
                ce.unsetPreferredService(this);
            }
        } catch (Exception ignored) {
        }
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        long now = System.currentTimeMillis();
        if (now - lastBackPressMs < 2000L) {
            super.onBackPressed();
        } else {
            lastBackPressMs = now;
            Toast.makeText(this, "Appuyez encore une fois pour quitter LaboPocket Pro", Toast.LENGTH_SHORT).show();
        }
    }

    private void evalJs(String script) {
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(script, null);
            }
        });
    }

    private void launchApkInstaller(File apkFile) {
        try {
            Uri uri = ApkUpdateProvider.getUpdateApkUri(this, apkFile.getName());
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (Exception e) {
            evalJs("window.onAndroidUpdateProgress && window.onAndroidUpdateProgress(0, " +
                    JSONObject.quote("Erreur ouverture installateur : " + e.getMessage()) + ", true);");
        }
    }

    public class AndroidBridge {

        @JavascriptInterface
        public String getNfcStatus() {
            try {
                NfcAdapter adapter = NfcAdapter.getDefaultAdapter(MainActivity.this);
                boolean hasHce = getPackageManager().hasSystemFeature(PackageManager.FEATURE_NFC_HOST_CARD_EMULATION);
                JSONObject obj = new JSONObject();
                obj.put("supported", adapter != null);
                obj.put("hceSupported", adapter != null && hasHce);
                obj.put("enabled", adapter != null && adapter.isEnabled());
                return obj.toString();
            } catch (Exception e) {
                return "{\"supported\":false,\"hceSupported\":false,\"enabled\":false}";
            }
        }

        @JavascriptInterface
        public void startNfcRemiseTransfer(String payload) {
            runOnUiThread(() -> {
                NfcAdapter adapter = NfcAdapter.getDefaultAdapter(MainActivity.this);
                if (adapter == null) {
                    evalJs("window.onAndroidNfcStatus && window.onAndroidNfcStatus('unsupported', 'Cet appareil ne possède pas de puce NFC.');");
                    return;
                }
                if (!adapter.isEnabled()) {
                    evalJs("window.onAndroidNfcStatus && window.onAndroidNfcStatus('disabled', 'NFC désactivé — activez-le pour transmettre sans contact.');");
                    return;
                }
                nfcTransferActive = true;
                NfcRemiseService.setActivePayload(payload, new NfcRemiseService.TransferListener() {
                    @Override
                    public void onReaderConnected(int totalBytes) {
                        evalJs("window.onAndroidNfcStatus && window.onAndroidNfcStatus('sending', 'Connexion avec DocPocket Medoc détectée…');");
                    }

                    @Override
                    public void onTransferAcked() {
                        evalJs("window.onAndroidNfcStatus && window.onAndroidNfcStatus('acked', 'Remise reçue et confirmée par le médecin via NFC !');");
                    }
                });
                setPreferredNfcService(true);
                evalJs("window.onAndroidNfcStatus && window.onAndroidNfcStatus('ready', 'NFC prêt — Approchez le téléphone du médecin (DocPocket Medoc).');");
            });
        }

        @JavascriptInterface
        public void stopNfcRemiseTransfer() {
            runOnUiThread(() -> {
                nfcTransferActive = false;
                setPreferredNfcService(false);
                NfcRemiseService.clearActivePayload();
            });
        }

        @JavascriptInterface
        public void openNfcSettings() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_NFC_SETTINGS));
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(Settings.ACTION_WIRELESS_SETTINGS));
                    } catch (Exception ignored) {
                    }
                }
            });
        }

        @JavascriptInterface
        public String getAppInfo() {
            try {
                JSONObject obj = new JSONObject();
                obj.put("isAndroidApk", true);
                obj.put("packageName", getPackageName());
                obj.put("versionName", BuildConfig.VERSION_NAME);
                obj.put("versionCode", BuildConfig.VERSION_CODE);
                return obj.toString();
            } catch (Exception e) {
                return "{\"isAndroidApk\":true}";
            }
        }

        @JavascriptInterface
        public boolean isNativeBackupFolderSupported() {
            return true;
        }

        @JavascriptInterface
        public void chooseNativeBackupFolder(String tenantKey) {
            pendingBackupTenantKey = sanitizeTenantKey(tenantKey);
            runOnUiThread(() -> {
                try {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
                    intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                            | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION
                            | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
                    startActivityForResult(intent, REQ_BACKUP_TREE);
                } catch (Exception e) {
                    evalJs("window.onAndroidBackupDirSelected && window.onAndroidBackupDirSelected(false, null, " +
                            JSONObject.quote("Impossible d'ouvrir le sélecteur de dossier : " + e.getMessage()) + ");");
                }
            });
        }

        @JavascriptInterface
        public String getNativeBackupFolderInfo(String tenantKey) {
            try {
                Uri treeUri = getSavedBackupTreeUri(tenantKey);
                JSONObject obj = new JSONObject();
                obj.put("supported", true);
                obj.put("configured", treeUri != null);
                obj.put("dirName", treeUri != null ? resolveTreeDisplayName(treeUri) : JSONObject.NULL);
                return obj.toString();
            } catch (Exception e) {
                return "{\"supported\":true,\"configured\":false}";
            }
        }

        @JavascriptInterface
        public void clearNativeBackupFolder(String tenantKey) {
            SharedPreferences prefs = getSharedPreferences(BACKUP_PREFS, MODE_PRIVATE);
            prefs.edit().remove("tree_" + sanitizeTenantKey(tenantKey)).apply();
        }

        @JavascriptInterface
        public String writeNativeBackupFile(String tenantKey, String filename, String jsonContent, int maxFiles) {
            JSONObject res = new JSONObject();
            try {
                Uri treeUri = getSavedBackupTreeUri(tenantKey);
                if (treeUri == null) {
                    res.put("ok", false);
                    res.put("error", "Aucun dossier sélectionné.");
                    return res.toString();
                }
                ContentResolver resolver = getContentResolver();
                String treeDocId = DocumentsContract.getTreeDocumentId(treeUri);
                Uri parentDocUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, treeDocId);
                Uri createdUri = DocumentsContract.createDocument(resolver, parentDocUri, "application/json", filename);
                if (createdUri == null) {
                    throw new IOException("Création du fichier refusée dans ce dossier.");
                }
                try (OutputStream out = resolver.openOutputStream(createdUri, "w")) {
                    if (out == null) throw new IOException("Flux d'écriture indisponible.");
                    out.write(jsonContent.getBytes(StandardCharsets.UTF_8));
                }

                // Rotation stricte : garder au plus maxFiles fichiers auto/manuels labopocket_backup_*.json
                int limit = maxFiles > 0 ? maxFiles : 5;
                List<BackupFileMeta> all = queryBackupChildren(treeUri);
                List<BackupFileMeta> autoFiles = new ArrayList<>();
                for (BackupFileMeta meta : all) {
                    if (meta.name.startsWith("labopocket_backup_") && meta.name.endsWith(".json")) {
                        autoFiles.add(meta);
                    }
                }
                for (int i = limit; i < autoFiles.size(); i++) {
                    try {
                        Uri delUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, autoFiles.get(i).docId);
                        DocumentsContract.deleteDocument(resolver, delUri);
                    } catch (Exception ignored) {
                    }
                }

                res.put("ok", true);
                res.put("dirName", resolveTreeDisplayName(treeUri));
                res.put("filename", filename);
                return res.toString();
            } catch (Exception e) {
                try {
                    res.put("ok", false);
                    res.put("error", e.getMessage());
                } catch (Exception ignored) {
                }
                return res.toString();
            }
        }

        @JavascriptInterface
        public String listNativeBackupFiles(String tenantKey) {
            JSONArray arr = new JSONArray();
            try {
                Uri treeUri = getSavedBackupTreeUri(tenantKey);
                if (treeUri == null) return "[]";
                List<BackupFileMeta> list = queryBackupChildren(treeUri);
                for (BackupFileMeta meta : list) {
                    JSONObject o = new JSONObject();
                    o.put("docId", meta.docId);
                    o.put("name", meta.name);
                    o.put("sizeBytes", meta.sizeBytes);
                    o.put("lastModified", meta.lastModified);
                    arr.put(o);
                }
            } catch (Exception ignored) {
            }
            return arr.toString();
        }

        @JavascriptInterface
        public String readNativeBackupFile(String tenantKey, String docId) {
            try {
                Uri treeUri = getSavedBackupTreeUri(tenantKey);
                if (treeUri == null || docId == null || docId.isEmpty()) return "";
                Uri docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId);
                try (InputStream in = getContentResolver().openInputStream(docUri);
                     BufferedReader reader = new BufferedReader(new InputStreamReader(in, StandardCharsets.UTF_8))) {
                    StringBuilder sb = new StringBuilder();
                    String line;
                    while ((line = reader.readLine()) != null) {
                        sb.append(line).append('\n');
                    }
                    return sb.toString();
                }
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public void saveBase64File(String filename, String mimeType, String base64Data) {
            new Thread(() -> {
                try {
                    String safeName = (filename == null || filename.trim().isEmpty())
                            ? "export_labopocket.bin"
                            : filename.replaceAll("[\\\\/:*?\"<>|]", "_");
                    String safeMime = (mimeType == null || mimeType.trim().isEmpty())
                            ? "application/octet-stream"
                            : mimeType;
                    byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);

                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                        ContentValues values = new ContentValues();
                        values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                        values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
                        values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/LaboPocketPro");
                        ContentResolver resolver = getContentResolver();
                        Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                        if (uri == null) throw new IOException("Impossible de créer le fichier dans Téléchargements.");
                        try (OutputStream out = resolver.openOutputStream(uri)) {
                            if (out == null) throw new IOException("Flux d'écriture indisponible.");
                            out.write(bytes);
                        }
                    } else {
                        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "LaboPocketPro");
                        if (!dir.exists()) dir.mkdirs();
                        File target = new File(dir, safeName);
                        try (FileOutputStream fos = new FileOutputStream(target)) {
                            fos.write(bytes);
                        }
                    }

                    String okMsg = "Enregistré dans Téléchargements/LaboPocketPro/" + safeName;
                    evalJs("window.onAndroidFileSaved && window.onAndroidFileSaved(" + JSONObject.quote(okMsg) + ", true);");
                } catch (Exception e) {
                    String errMsg = "Échec enregistrement fichier : " + e.getMessage();
                    evalJs("window.onAndroidFileSaved && window.onAndroidFileSaved(" + JSONObject.quote(errMsg) + ", false);");
                }
            }).start();
        }

        @JavascriptInterface
        public void downloadAndInstallApk(String apkUrl, String versionLabel) {
            new Thread(() -> {
                HttpURLConnection conn = null;
                try {
                    evalJs("window.onAndroidUpdateProgress && window.onAndroidUpdateProgress(5, " +
                            JSONObject.quote("Connexion au serveur de mise à jour…") + ", false);");

                    String currentUrl = apkUrl;
                    for (int hop = 0; hop < 5; hop++) {
                        conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                        conn.setInstanceFollowRedirects(false);
                        conn.setConnectTimeout(15000);
                        conn.setReadTimeout(30000);
                        int code = conn.getResponseCode();
                        if (code >= 300 && code < 400) {
                            String next = conn.getHeaderField("Location");
                            conn.disconnect();
                            if (next == null || next.isEmpty()) break;
                            currentUrl = next;
                            continue;
                        }
                        break;
                    }

                    if (conn == null || conn.getResponseCode() >= 400) {
                        int errCode = conn != null ? conn.getResponseCode() : 0;
                        throw new IOException("Serveur HTTP " + errCode);
                    }

                    File updatesDir = new File(getCacheDir(), "updates");
                    if (!updatesDir.exists()) updatesDir.mkdirs();
                    File apkFile = new File(updatesDir, "LaboPocket-Pro-update.apk");

                    long total = conn.getContentLengthLong();
                    long downloaded = 0;
                    int lastReported = -1;

                    try (InputStream in = conn.getInputStream();
                         FileOutputStream out = new FileOutputStream(apkFile)) {
                        byte[] buf = new byte[16384];
                        int read;
                        while ((read = in.read(buf)) != -1) {
                            out.write(buf, 0, read);
                            downloaded += read;
                            int pct = total > 0 ? (int) Math.min(99, (downloaded * 100L) / total) : 50;
                            if (pct != lastReported && (pct % 5 == 0 || pct == 99)) {
                                lastReported = pct;
                                String msg = "Téléchargement v" + (versionLabel != null ? versionLabel : "") + "…";
                                evalJs("window.onAndroidUpdateProgress && window.onAndroidUpdateProgress(" + pct + ", " +
                                        JSONObject.quote(msg) + ", false);");
                            }
                        }
                    }

                    evalJs("window.onAndroidUpdateProgress && window.onAndroidUpdateProgress(100, " +
                            JSONObject.quote("Téléchargement terminé — Lancement de l'installation…") + ", false);");

                    runOnUiThread(() -> {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
                            pendingInstallApkFile = apkFile;
                            Toast.makeText(
                                    MainActivity.this,
                                    "Autorisez l'installation depuis cette source pour installer la mise à jour.",
                                    Toast.LENGTH_LONG
                            ).show();
                            Intent permIntent = new Intent(
                                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                                    Uri.parse("package:" + getPackageName())
                            );
                            startActivityForResult(permIntent, REQ_UNKNOWN_SOURCES);
                        } else {
                            launchApkInstaller(apkFile);
                        }
                    });
                } catch (Exception e) {
                    evalJs("window.onAndroidUpdateProgress && window.onAndroidUpdateProgress(0, " +
                            JSONObject.quote("Erreur téléchargement APK : " + e.getMessage()) + ", true);");
                } finally {
                    if (conn != null) conn.disconnect();
                }
            }).start();
        }
    }
}
