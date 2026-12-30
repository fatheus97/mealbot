package com.trymealbot.app;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import com.capacitorjs.plugins.localnotifications.TimedNotificationPublisher;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Makes the alarm of a cooking timer an alarm clock. @capacitor/local-notifications sets it as an
 * exact alarm, and some phones deliver those late: a realme rang 84 seconds after a timer of two
 * minutes, and would be 26 minutes late after 35. An alarm clock is what the person hears it as,
 * and the system does not move it, in deep sleep either.
 *
 * It takes over the plugin's own PendingIntent, so there is one alarm for a timer, it shows the
 * plugin's notification, and the plugin's cancel() takes it off. The page's half is
 * frontend/src/contexts/timerNotifications.ts.
 */
@CapacitorPlugin
public class TimerAlarm extends Plugin {

    @PluginMethod
    public void ringOnTime(PluginCall call) {
        Integer id = call.getInt("id");
        Long at = call.getLong("at");
        if (id == null || at == null) {
            call.reject("id and at are required");
            return;
        }
        Context context = getContext();
        // The same flags as the plugin's: Android tells PendingIntents apart by them.
        int mutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S ? PendingIntent.FLAG_MUTABLE : 0;
        PendingIntent ring = PendingIntent.getBroadcast(
            context,
            id,
            new Intent(context, TimedNotificationPublisher.class),
            PendingIntent.FLAG_NO_CREATE | mutable
        );
        if (ring == null) {
            call.reject("No such timer");
            return;
        }
        // Where a tap on the phone's "next alarm" leads.
        PendingIntent open = PendingIntent.getActivity(
            context,
            0,
            context.getPackageManager().getLaunchIntentForPackage(context.getPackageName()),
            PendingIntent.FLAG_IMMUTABLE
        );
        try {
            context.getSystemService(AlarmManager.class).setAlarmClock(new AlarmManager.AlarmClockInfo(at, open), ring);
        } catch (SecurityException e) {
            // "Alarms & reminders" was switched off just now.
            call.reject("Mealbot may not set alarms", e);
            return;
        }
        call.resolve();
    }
}
