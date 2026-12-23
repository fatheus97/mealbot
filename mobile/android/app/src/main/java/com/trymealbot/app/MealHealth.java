package com.trymealbot.app;

import android.health.connect.HealthConnectException;
import android.health.connect.HealthConnectManager;
import android.health.connect.HealthPermissions;
import android.health.connect.InsertRecordsResponse;
import android.health.connect.RecordIdFilter;
import android.health.connect.datatypes.Metadata;
import android.health.connect.datatypes.NutritionRecord;
import android.health.connect.datatypes.units.Energy;
import android.health.connect.datatypes.units.Mass;
import android.os.Build;
import android.os.OutcomeReceiver;
import androidx.annotation.RequiresApi;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.time.Instant;
import java.util.List;

/**
 * Writes one serving of a cooked meal to Health Connect, and takes it back when the meal is no
 * longer cooked. Android's half of what mobile/meal-health does on the iPhone, under the same name
 * and for the same page (frontend/src/health/appleHealth.ts). It reads nothing.
 *
 * ponytail: Android 14 and later, where Health Connect is a part of the phone. Older phones have it
 * as an app of its own, which needs Google's library.
 */
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
@CapacitorPlugin(name = "MealHealth", permissions = @Permission(alias = "meals", strings = HealthPermissions.WRITE_NUTRITION))
public class MealHealth extends Plugin {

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
        NutritionRecord meal;
        try {
            String name = call.getString("name", "").trim();
            if (name.isEmpty() || name.length() > 200) throw new IllegalArgumentException("name must be 1 to 200 characters");
            Instant now = Instant.now();
            // Of two entries with the same id the higher version stays: the meal's latest.
            Metadata entry = new Metadata.Builder().setClientRecordId(id(call)).setClientRecordVersion(now.toEpochMilli()).build();
            meal = new NutritionRecord.Builder(entry, now.minusSeconds(1), now)
                .setMealName(name)
                .setEnergy(Energy.fromCalories(amount(call, "kcal", 10_000) * 1000))
                .setProtein(Mass.fromGrams(amount(call, "protein", 1_000)))
                .setTotalFat(Mass.fromGrams(amount(call, "fat", 1_000)))
                .setTotalCarbohydrate(Mass.fromGrams(amount(call, "carbohydrate", 2_000)))
                .build();
        } catch (IllegalArgumentException e) {
            call.reject(e.getMessage(), "BAD_INPUT");
            return;
        }
        health.insertRecords(
            List.of(meal),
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
            id = id(call);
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

    private static String id(PluginCall call) {
        String id = call.getString("id", "");
        if (id.isEmpty()) throw new IllegalArgumentException("id is missing");
        return id;
    }

    /** The page is a web page, so its numbers are checked here too. */
    private static double amount(PluginCall call, String key, double max) {
        Double value = call.getDouble(key);
        // Written so that NaN fails too.
        if (value == null || !(value >= 0 && value <= max)) throw new IllegalArgumentException(key + " must be a number from 0 to " + max);
        return value;
    }
}
