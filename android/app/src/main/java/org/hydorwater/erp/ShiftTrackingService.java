package org.hydorwater.erp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import android.content.pm.ServiceInfo;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Foreground location tracking bound to the employee's shift:
 * starts on shift check-in, stops on shift check-out. Posts location pings to
 * <apiBase>/field/location so the control room can see the field team live.
 *
 * Uses the framework LocationManager (GPS + network) instead of Google Play
 * Services so it also works on Huawei devices without GMS. The persistent
 * notification is mandatory on Android 8+ for a foreground service; it is
 * honest about what is happening — tracking is active for the shift only.
 */
public class ShiftTrackingService extends Service {

    public static final String ACTION_START = "org.hydorwater.erp.action.START_SHIFT_TRACKING";
    public static final String ACTION_STOP = "org.hydorwater.erp.action.STOP_SHIFT_TRACKING";
    private static final String PREFS = "hydor_shift";
    private static final String CHANNEL_ID = "hydor_shift_tracking";
    private static final int NOTIF_ID = 4201;
    private static final long MIN_TIME_MS = 120_000L;   // at most one fix per 2 minutes
    private static final float MIN_DISTANCE_M = 20f;      // or when actually moving 20m+

    private LocationManager lm;
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private Location pendingRetry;

    private final LocationListener listener = new LocationListener() {
        @Override public void onLocationChanged(Location location) { enqueue(location); }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
        @Override public void onProviderEnabled(String provider) { }
        @Override public void onProviderDisabled(String provider) { }
    };

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        boolean active = prefs().getBoolean("active", false);
        String action = intent != null ? intent.getAction() : null;
        if (ACTION_STOP.equals(action) || (!active && intent != null)) {
            shutdown();
            return START_NOT_STICKY;
        }
        if (!active && intent == null) { shutdown(); return START_NOT_STICKY; }

        goForeground();
        registerProviders();
        // Report the freshest known position immediately so the control room sees the check-in.
        Location last = lastKnown();
        if (last != null) enqueue(last);
        return START_STICKY; // survive process reclaim; re-checks prefs on restart
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    private void goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null && Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "تتبع الوردية", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("إشعار أثناء الوردية فقط — يتوقف عند تسجيل الخروج");
            nm.createNotificationChannel(ch);
        }
        Notification n = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(getApplicationInfo().icon)
                .setContentTitle("وردية العمل نشطة")
                .setContentText("يتم تتبع موقعك لتنسيق الزيارات — يتوقف عند تسجيل الخروج")
                .setOngoing(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .build();
        if (Build.VERSION.SDK_INT >= 29) {
            ServiceCompat.startForeground(this, NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIF_ID, n);
        }
    }

    private void registerProviders() {
        if (lm == null) lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (lm == null) return;
        for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try {
                lm.requestLocationUpdates(p, MIN_TIME_MS, MIN_DISTANCE_M, listener, Looper.getMainLooper());
            } catch (SecurityException | IllegalArgumentException e) {
                // provider missing or permission not granted yet — the other provider may still work
            }
        }
    }

    private Location lastKnown() {
        if (lm == null) return null;
        Location best = null;
        for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try {
                Location l = lm.getLastKnownLocation(p);
                if (l != null && (best == null || l.getElapsedRealtimeNanos() > best.getElapsedRealtimeNanos())) best = l;
            } catch (SecurityException e) { }
        }
        // only report something that is plausibly where the employee is now
        return best != null && (System.currentTimeMillis() - best.getTime()) < 5 * 60_000L ? best : null;
    }

    private void enqueue(Location location) {
        if (location == null) return;
        io.execute(() -> {
            if (!post(location) && pendingRetry == null) pendingRetry = location;
            if (pendingRetry != null && pendingRetry != location && post(pendingRetry)) pendingRetry = null;
        });
    }

    /** POST one ping; returns true when the server accepted it. */
    private boolean post(Location location) {
        String base = prefs().getString("apiBase", "");
        if (base == null || base.trim().isEmpty()) return false;
        String url = base.trim().replaceAll("/+$", "") + "/field/location";
        try {
            StringBuilder json = new StringBuilder("{");
            json.append("\"sessionId\":").append(quote(prefs().getString("sessionId", "")));
            json.append(",\"employeeId\":").append(quote(prefs().getString("employeeId", "")));
            json.append(",\"employeeName\":").append(quote(prefs().getString("employeeName", "")));
            json.append(",\"lat\":").append(location.getLatitude());
            json.append(",\"lon\":").append(location.getLongitude());
            json.append(",\"accuracy\":").append(location.hasAccuracy() ? location.getAccuracy() : -1);
            json.append(",\"provider\":").append(quote(location.getProvider()));
            json.append(",\"ts\":").append(location.getTime());
            json.append("}");
            HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            String token = prefs().getString("token", "");
            if (token != null && !token.isEmpty()) c.setRequestProperty("Authorization", "Bearer " + token);
            try (OutputStream os = c.getOutputStream()) {
                os.write(json.toString().getBytes(StandardCharsets.UTF_8));
            }
            int code = c.getResponseCode();
            c.disconnect();
            return code >= 200 && code < 300;
        } catch (Exception e) {
            return false; // offline — retried with the next fix
        }
    }

    private static String quote(String s) {
        if (s == null) s = "";
        StringBuilder b = new StringBuilder("\"");
        for (char ch : s.toCharArray()) {
            if (ch == '"' || ch == '\\') b.append('\\');
            b.append(ch);
        }
        return b.append('"').toString();
    }

    private void shutdown() {
        try {
            if (lm != null) lm.removeUpdates(listener);
        } catch (SecurityException e) { }
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        try { if (lm != null) lm.removeUpdates(listener); } catch (SecurityException e) { }
        io.shutdown();
        super.onDestroy();
    }
}
