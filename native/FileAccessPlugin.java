package com.pdfeditor.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

@CapacitorPlugin(name = "FileAccess")
public class FileAccessPlugin extends Plugin {

    private Intent launchIntent;

    @Override
    public void load() {
        launchIntent = getActivity().getIntent();
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        JSObject o = readIntent(intent);
        if (o != null) notifyListeners("fileIntent", o, true);
    }

    @PluginMethod
    public void getLaunchFile(PluginCall call) {
        JSObject o = readIntent(launchIntent);
        launchIntent = null;
        call.resolve(o != null ? o : new JSObject());
    }

    private JSObject readIntent(Intent intent) {
        if (intent == null) return null;
        String action = intent.getAction();
        if (!Intent.ACTION_VIEW.equals(action) && !Intent.ACTION_EDIT.equals(action)) return null;
        Uri uri = intent.getData();
        if (uri == null) return null;
        try {
            ContentResolver cr = getContext().getContentResolver();
            boolean canWrite = getContext().checkCallingOrSelfUriPermission(
                    uri, Intent.FLAG_GRANT_WRITE_URI_PERMISSION) == android.content.pm.PackageManager.PERMISSION_GRANTED;
            String name = displayName(cr, uri);
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("name", name);
            ret.put("canWrite", canWrite);
            ret.put("data", Base64.encodeToString(readAll(cr, uri), Base64.NO_WRAP));
            return ret;
        } catch (Exception e) {
            return null;
        }
    }

    private String displayName(ContentResolver cr, Uri uri) {
        String name = "document.pdf";
        Cursor c = null;
        try {
            c = cr.query(uri, null, null, null, null);
            if (c != null && c.moveToFirst()) {
                int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (i >= 0 && c.getString(i) != null) name = c.getString(i);
            }
        } catch (Exception ignored) {
        } finally {
            if (c != null) c.close();
        }
        return name;
    }

    private byte[] readAll(ContentResolver cr, Uri uri) throws Exception {
        InputStream in = cr.openInputStream(uri);
        ByteArrayOutputStream bos = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        int n;
        while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
        in.close();
        return bos.toByteArray();
    }

    @PluginMethod
    public void open(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("application/pdf");
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        startActivityForResult(call, intent, "openResult");
    }

    @ActivityCallback
    private void openResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            call.reject("cancelled", "cancelled");
            return;
        }
        Uri uri = result.getData().getData();
        ContentResolver cr = getContext().getContentResolver();
        boolean canWrite = true;
        try {
            cr.takePersistableUriPermission(uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        } catch (Exception e) {
            canWrite = false;
            try {
                cr.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (Exception ignored) { }
        }
        try {
            String name = "document.pdf";
            Cursor c = cr.query(uri, null, null, null, null);
            if (c != null) {
                try {
                    if (c.moveToFirst()) {
                        int i = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                        if (i >= 0) name = c.getString(i);
                    }
                } finally { c.close(); }
            }
            InputStream in = cr.openInputStream(uri);
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[65536];
            int n;
            while ((n = in.read(buf)) > 0) bos.write(buf, 0, n);
            in.close();
            JSObject ret = new JSObject();
            ret.put("uri", uri.toString());
            ret.put("name", name);
            ret.put("canWrite", canWrite);
            ret.put("data", Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP));
            call.resolve(ret);
        } catch (Exception e) {
            call.reject("Could not read the file: " + e.getMessage());
        }
    }

    @PluginMethod
    public void write(PluginCall call) {
        String uriStr = call.getString("uri");
        String data = call.getString("data");
        if (uriStr == null || data == null) { call.reject("Missing uri or data"); return; }
        try {
            Uri uri = Uri.parse(uriStr);
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            OutputStream out = getContext().getContentResolver().openOutputStream(uri, "wt");
            if (out == null) { call.reject("Cannot open the file for writing"); return; }
            out.write(bytes);
            out.flush();
            out.close();
            call.resolve();
        } catch (Exception e) {
            call.reject("Could not write the file: " + e.getMessage());
        }
    }
}
