package org.hydorwater.erp;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Shift tracking bridge. The web layer calls startShift when the employee
 * punches shift check-in and stopShift on check-out. Params persist in
 * SharedPreferences so a service restart (process reclaim, reboot) can be
 * re-armed by calling startShift with no args after app boot.
 */
@CapacitorPlugin(name = "HydorShift")
public class HydorShiftPlugin extends Plugin {

    private static final String PREFS = "hydor_shift";
    private static final int REQ_BG = 8801;
    private PluginCall pendingBgCall;

    @PluginMethod
    public void startShift(PluginCall call) {
        Context ctx = getContext();
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
                != PackageManager.PERMISSION_GRANTED) {
            call.reject("location permission missing");
            return;
        }
        SharedPreferences p = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        SharedPreferences.Editor e = p.edit();
        // Empty args = reuse stored values (boot re-arm path)
        putIfPresent(e, "apiBase", call.getString("apiBase"));
        putIfPresent(e, "employeeId", call.getString("employeeId"));
        putIfPresent(e, "employeeName", call.getString("employeeName"));
        putIfPresent(e, "token", call.getString("token"));
        if (!p.contains("sessionId")) e.putString("sessionId", "shift-" + System.currentTimeMillis());
        e.putBoolean("active", true);
        e.apply();

        // Android 10+: background location is required to keep receiving fixes
        // while the app is closed; ask for it once, explaining why.
        if (Build.VERSION.SDK_INT >= 29
                && ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                != PackageManager.PERMISSION_GRANTED) {
            JSObject r = new JSObject();
            r.put("needsBackgroundPermission", true);
            call.resolve(r);
            return;
        }
        launch();
        call.resolve(new JSObject().put("active", true));
    }

    @PluginMethod
    public void stopShift(PluginCall call) {
        Context ctx = getContext();
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putBoolean("active", false).apply();
        Intent i = new Intent(ctx, ShiftTrackingService.class);
        i.setAction(ShiftTrackingService.ACTION_STOP);
        ctx.startService(i);
        call.resolve();
    }

    @PluginMethod
    public void isActive(PluginCall call) {
        boolean a = getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getBoolean("active", false);
        call.resolve(new JSObject().put("active", a));
    }

    @PluginMethod
    public void requestBgPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29) {
            call.resolve(new JSObject().put("granted", true));
            return;
        }
        Activity a = getActivity();
        if (a == null) { call.reject("no activity"); return; }
        if (ContextCompat.checkSelfPermission(getContext(), Manifest.permission.ACCESS_BACKGROUND_LOCATION)
                == PackageManager.PERMISSION_GRANTED) {
            call.resolve(new JSObject().put("granted", true));
            return;
        }
        pendingBgCall = call;
        ActivityCompat.requestPermissions(a,
                new String[]{Manifest.permission.ACCESS_BACKGROUND_LOCATION}, REQ_BG);
    }

    @Override
    protected void handleRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.handleRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_BG && pendingBgCall != null) {
            boolean granted = grantResults.length > 0
                    && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            PluginCall c = pendingBgCall;
            pendingBgCall = null;
            c.resolve(new JSObject().put("granted", granted));
            if (granted) launch(); // continue the shift the employee already started
        }
    }

    private void putIfPresent(SharedPreferences.Editor e, String key, String value) {
        if (value != null && !value.isEmpty()) e.putString(key, value);
    }

    private void launch() {
        Context ctx = getContext();
        Intent i = new Intent(ctx, ShiftTrackingService.class);
        i.setAction(ShiftTrackingService.ACTION_START);
        ContextCompat.startForegroundService(ctx, i);
    }
}
