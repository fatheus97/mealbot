package com.trymealbot.app;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import com.getcapacitor.Logger;
import com.getcapacitor.Plugin;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Only addresses under /app open inside the app. The rest of the site (the front page and the
 * terms, both with the web's prices) opens in the browser. iOS does this by itself, Android
 * keeps the whole host inside. Other hosts go to the browser without this.
 */
@CapacitorPlugin
public class SiteLinks extends Plugin {

    @Override
    public Boolean shouldOverrideLoad(Uri url) {
        String server = bridge.getServerUrl();
        if (server == null) return null;
        Uri app = Uri.parse(server);
        if (!app.getScheme().equals(url.getScheme()) || !app.getAuthority().equals(url.getAuthority())) return null;
        String path = url.getPath();
        if (path.equals(app.getPath()) || path.startsWith(app.getPath() + "/")) return null;
        try {
            getActivity().startActivity(new Intent(Intent.ACTION_VIEW, url));
        } catch (ActivityNotFoundException e) {
            Logger.warn("SiteLinks", "No browser for " + path);
        }
        return true;
    }
}
