package org.hydorwater.erp;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.location.LocationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

/**
 * Shift tracking bridge: permission status for the app's lock screen, and start/stop of the
 * tracking service. The request methods only open Android's prompt or settings page; the web
 * layer re-reads locationStatus to see what the employee chose.
 */
@CapacitorPlugin(name = "HydorShift")
public class HydorShiftPlugin extends Plugin {

    private static final String PREFS = ShiftTrackingService.PREFS;

    private boolean has(String permission) {
        return ContextCompat.checkSelfPermission(getContext(), permission) == PackageManager.PERMISSION_GRANTED;
    }

    @PluginMethod
    public void locationStatus(PluginCall call) {
        Context ctx = getContext();
        boolean precise = has(Manifest.permission.ACCESS_FINE_LOCATION);
        boolean background = Build.VERSION.SDK_INT >= 29 ? has(Manifest.permission.ACCESS_BACKGROUND_LOCATION) : precise;
        LocationManager lm = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
        JSObject r = new JSObject();
        r.put("precise", precise);
        r.put("background", background);
        r.put("gps", lm != null && LocationManagerCompat.isLocationEnabled(lm));
        r.put("battery", Build.VERSION.SDK_INT < 23 || (pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName())));
        call.resolve(r);
    }

    @PluginMethod
    public void requestForeground(PluginCall call) {
        ask(call, new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION});
    }

    /** Android 11+ opens the app's location page, where the employee picks "Allow all the time". */
    @PluginMethod
    public void requestBackground(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 29) ask(call, new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION});
        else call.resolve();
    }

    /** Android 13+ hides the "shift active" notification until this is allowed. */
    @PluginMethod
    public void requestNotifications(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 33 && !has("android.permission.POST_NOTIFICATIONS")) {
            ask(call, new String[]{"android.permission.POST_NOTIFICATIONS"});
        } else {
            call.resolve();
        }
    }

    private void ask(PluginCall call, String[] permissions) {
        Activity a = getActivity();
        if (a == null) { call.reject("no activity"); return; }
        ActivityCompat.requestPermissions(a, permissions, 8801);
        call.resolve();
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        open(call, new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:" + getContext().getPackageName())));
    }

    @PluginMethod
    public void openLocationSettings(PluginCall call) {
        open(call, new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
    }

    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        if (Build.VERSION.SDK_INT < 23) { call.resolve(); return; }
        open(call, new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:" + getContext().getPackageName())));
    }

    private void open(PluginCall call, Intent intent) {
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("cannot open settings");
        }
    }

    @PluginMethod
    public void startShift(PluginCall call) {
        Context ctx = getContext();
        if (!has(Manifest.permission.ACCESS_FINE_LOCATION)) {
            call.reject("location permission missing");
            return;
        }
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String employee = call.getString("employeeId", "");
        // Points still queued for someone else on a shared phone must never be sent under this sign-in.
        if (!employee.isEmpty() && !employee.equals(p.getString("employeeId", ""))) {
            new File(ctx.getFilesDir(), ShiftTrackingService.QUEUE_FILE).delete();
        }
        SharedPreferences.Editor e = p.edit();
        putIfPresent(e, "apiBase", call.getString("apiBase"));
        putIfPresent(e, "employeeId", employee);
        putIfPresent(e, "token", call.getString("token"));
        e.putString("shiftDate", ShiftTrackingService.ammanDate(System.currentTimeMillis()));
        e.putBoolean("active", true);
        e.apply();

        Intent i = new Intent(ctx, ShiftTrackingService.class);
        i.setAction(ShiftTrackingService.ACTION_START);
        try {
            ContextCompat.startForegroundService(ctx, i);
            call.resolve(new JSObject().put("active", true));
        } catch (RuntimeException ex) {
            call.reject("could not start tracking");
        }
    }

    @PluginMethod
    public void stopShift(PluginCall call) {
        Context ctx = getContext();
        boolean wasActive = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("active", false);
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean("active", false).apply();
        if (wasActive) {
            Intent i = new Intent(ctx, ShiftTrackingService.class);
            i.setAction(ShiftTrackingService.ACTION_STOP);
            try {
                ctx.startService(i);
            } catch (RuntimeException ex) {
                ctx.stopService(i);
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void isActive(PluginCall call) {
        boolean a = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean("active", false);
        call.resolve(new JSObject().put("active", a));
    }

    private void putIfPresent(SharedPreferences.Editor e, String key, String value) {
        if (value != null && !value.isEmpty()) e.putString(key, value);
    }
}
