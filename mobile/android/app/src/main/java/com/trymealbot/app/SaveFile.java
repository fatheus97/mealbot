package com.trymealbot.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * Saves a file the page made ("Download my data"). A web view does not: the click on such a link
 * does nothing. The person picks the place in Android's own window, so the app needs no permission.
 * The page's half is frontend/src/utils/saveFile.ts.
 */
@CapacitorPlugin
public class SaveFile extends Plugin {

    @PluginMethod
    public void save(PluginCall call) {
        Intent picker = new Intent(Intent.ACTION_CREATE_DOCUMENT)
            .addCategory(Intent.CATEGORY_OPENABLE)
            .setType(call.getString("type"))
            .putExtra(Intent.EXTRA_TITLE, call.getString("name"));
        try {
            startActivityForResult(call, picker, "picked");
        } catch (ActivityNotFoundException e) {
            call.reject("Nothing to pick a place with", e);
        }
    }

    @ActivityCallback
    private void picked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri file = result.getData() == null ? null : result.getData().getData();
        if (file != null) {
            try (OutputStream out = getContext().getContentResolver().openOutputStream(file, "wt")) {
                out.write(call.getString("text").getBytes(StandardCharsets.UTF_8));
            } catch (IOException | RuntimeException e) {
                call.reject("Not written", e);
                return;
            }
        }
        // Also when the person changed their mind: nothing went wrong.
        call.resolve();
    }

    /** Capacitor would keep the call, the whole file with it, and Android ends an app that keeps over 1 MB. */
    @Override
    protected Bundle saveInstanceState() {
        return null;
    }
}
