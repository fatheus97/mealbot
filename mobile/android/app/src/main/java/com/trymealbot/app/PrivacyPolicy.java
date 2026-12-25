package com.trymealbot.app;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import com.getcapacitor.Logger;

/**
 * Health Connect's "privacy policy" link leads here, and on to the policy in the browser. Without
 * it Android does not even ask for the permission. An activity of its own: MainActivity would close
 * the question it was opened from.
 */
public class PrivacyPolicy extends Activity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://trymealbot.com/privacy")));
        } catch (ActivityNotFoundException e) {
            Logger.warn("PrivacyPolicy", "No browser");
        }
        finish();
    }
}
