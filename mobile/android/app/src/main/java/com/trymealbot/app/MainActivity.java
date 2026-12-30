package com.trymealbot.app;

import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

public class MainActivity extends BridgeActivity {

    // The site comes over the network, and until then the web view is an empty sheet, so the
    // launch screen stays. ponytail: for 4 seconds at most, then the page's ground colour shows.
    // The launch screen holds the window back, and Android calls an app without a window "not
    // responding" after 5. A picture of our own over the web view could stay longer.
    private static final long LAUNCH_SCREEN_MAX_MS = 4_000;

    private boolean loaded;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen launchScreen = SplashScreen.installSplashScreen(this);
        registerPlugin(SiteLinks.class);
        registerPlugin(SaveFile.class);
        registerPlugin(MealbotStore.class);
        registerPlugin(TimerAlarm.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) registerPlugin(MealHealth.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        if (bridge == null) return; // a phone without a web view: Capacitor shows its own message

        // Behind the page and the system bars, the page's own ground instead of white.
        bridge.getWebView().setBackgroundColor(Color.TRANSPARENT);

        launchScreen.setKeepOnScreenCondition(() -> !loaded);
        new Handler(Looper.getMainLooper()).postDelayed(() -> loaded = true, LAUNCH_SCREEN_MAX_MS);
        bridge.addWebViewListener(
            new WebViewListener() {
                @Override
                public void onPageLoaded(WebView webView) {
                    loaded = true;
                }
            }
        );

        // Back goes back in the page, as in a browser. On the first page it leaves the app, which
        // stays in memory with its timers.
        getOnBackPressedDispatcher().addCallback(
            this,
            new OnBackPressedCallback(true) {
                @Override
                public void handleOnBackPressed() {
                    WebView page = bridge.getWebView();
                    if (page.canGoBack()) page.goBack();
                    else moveTaskToBack(true);
                }
            }
        );
    }

    /** The manifest keeps the activity through a switch to dark, so the ground is set again. */
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        getWindow().setBackgroundDrawableResource(R.color.ground);
    }
}
