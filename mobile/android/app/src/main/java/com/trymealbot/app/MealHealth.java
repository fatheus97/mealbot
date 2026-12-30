package com.trymealbot.app;

import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.HealthPermissions;
import android.health.connect.InsertRecordsResponse;
import android.health.connect.RecordIdFilter;
import android.health.connect.datatypes.Metadata;
import android.health.connect.datatypes.NutritionRecord;
import android.health.connect.datatypes.Record;
import android.health.connect.datatypes.units.Energy;
import android.health.connect.datatypes.units.Mass;
import android.os.Build;
import android.os.OutcomeReceiver;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Writes one serving of each cooked meal to Health Connect, and takes it back when the meal is no
 * longer cooked. Android's half of what mobile/meal-health does on the iPhone, under the same name
 * and for the same page (frontend/src/health/appleHealth.ts). It reads nothing.
 *
 * ponytail: Android 14 and later, where Health Connect is a part of the phone. Older phones have it
 * as an app of its own, which needs Google's library.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
@CapacitorPlugin(name = "MealHealth", permissions = @Permission(alias = "meals", strings = HealthPermissions.WRITE_NUTRITION))
public class MealHealth extends Plugin {

    /** Many at once, for the ones cooked before (Settings). In one request: Health Connect limits their number. */
    @PluginMethod
    public void saveMeals(PluginCall call) {
        saveMeal(call);
    }

    /** A meal just cooked. */
    @PluginMethod
    public void saveMeal(PluginCall call) {
        if (getPermissionState("meals") == PermissionState.GRANTED) save(call);
        else requestPermissionForAlias("meals", call, "asked");
    }

    @PermissionCallback
    private void asked(PluginCall call) {
        if (getPermissionState("meals") == PermissionState.GRANTED) save(call);
        else call.reject("Mealbot may not write meals to Health Connect", "DENIED");
    }

    private void save(PluginCall call) {
        HealthConnectManager health = getContext().getSystemService(HealthConnectManager.class);
        if (health == null) {
            call.reject("Health Connect is not available on this phone", "UNAVAILABLE");
            return;
        }
        List<Record> meals = new ArrayList<>();
        try {
            if (call.getMethodName().equals("saveMeals")) {
                JSArray many = call.getArray("meals", new JSArray());
                if (many.length() == 0 || many.length() > 1_000) throw new IllegalArgumentException("meals must be a list of 1 to 1000");
                for (int i = 0; i < many.length(); i++) meals.add(toRecord(many.getJSONObject(i)));
            } else {
                meals.add(toRecord(call.getData()));
            }
        } catch (IllegalArgumentException | JSONException e) {
            call.reject(e.getMessage(), "BAD_INPUT");
            return;
        }
        health.insertRecords(
            meals,
            getContext().getMainExecutor(),
            new OutcomeReceiver<InsertRecordsResponse, HealthConnectException>() {
                @Override
                public void onResult(InsertRecordsResponse response) {
                    call.resolve(new JSObject().put("saved", true));
                }

                @Override
                public void onError(HealthConnectException e) {
                    call.reject("Saving to Health Connect failed", "SAVE_FAILED", e);
                }
            }
        );
    }

    /** "at", the time it was eaten in milliseconds, may be left out: now. Never in the future. */
    private static NutritionRecord toRecord(JSONObject meal) {
        String name = meal.optString("name").trim();
        if (name.isEmpty() || name.length() > 200) throw new IllegalArgumentException("name must be 1 to 200 characters");
        long now = System.currentTimeMillis();
        long at = meal.optLong("at", now);
        if (at <= 0) throw new IllegalArgumentException("at must be a time in milliseconds");
        Instant eaten = Instant.ofEpochMilli(Math.min(at, now));
        // Of two entries with the same id the higher version stays: the one written last.
        Metadata entry = new Metadata.Builder().setClientRecordId(id(meal)).setClientRecordVersion(now).build();
        return new NutritionRecord.Builder(entry, eaten.minusSeconds(1), eaten)
            .setMealName(name)
            .setEnergy(Energy.fromCalories(amount(meal, "kcal", 10_000) * 1000))
            .setProtein(Mass.fromGrams(amount(meal, "protein", 1_000)))
            .setTotalFat(Mass.fromGrams(amount(meal, "fat", 1_000)))
            .setTotalCarbohydrate(Mass.fromGrams(amount(meal, "carbohydrate", 2_000)))
            .build();
    }

    /** Resolves also when there is nothing to remove. An app can delete only what it wrote itself. */
    @PluginMethod
    public void removeMeal(PluginCall call) {
        HealthConnectManager health = getContext().getSystemService(HealthConnectManager.class);
        if (health == null || getPermissionState("meals") != PermissionState.GRANTED) {
            call.resolve();
            return;
        }
        String id;
        try {
            id = id(call.getData());
        } catch (IllegalArgumentException e) {
            call.reject(e.getMessage(), "BAD_INPUT");
            return;
        }
        health.deleteRecords(
            List.of(RecordIdFilter.fromClientRecordId(NutritionRecord.class, id)),
            getContext().getMainExecutor(),
            new OutcomeReceiver<Void, HealthConnectException>() {
                @Override
                public void onResult(Void nothing) {
                    call.resolve();
                }

                @Override
                public void onError(HealthConnectException e) {
                    call.reject("Removing from Health Connect failed", "REMOVE_FAILED", e);
                }
            }
        );
    }

    private static String id(JSONObject meal) {
        String id = meal.optString("id");
        if (id.isEmpty()) throw new IllegalArgumentException("id is missing");
        return id;
    }

    /** The page is a web page, so its numbers are checked here too. */
    private static double amount(JSONObject meal, String key, double max) {
        double value = meal.optDouble(key); // NaN when it is missing
        // Written so that NaN fails too.
        if (!(value >= 0 && value <= max)) throw new IllegalArgumentException(key + " must be a number from 0 to " + max);
        return value;
    }
}
