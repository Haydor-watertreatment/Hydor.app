package org.hydorwater.erp;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Foreground location tracking bound to the employee's shift: starts at check-in, stops at
 * check-out, sign-out or Amman midnight (the server accepts points only inside a recorded
 * shift of the same day).
 *
 * A point is taken about every 20 seconds, moving or not: the server treats points more than
 * 30 seconds apart as a gap in the route. Points are saved on the phone until the server has
 * them, so lost signal or a process restart does not lose them.
 *
 * Uses the framework LocationManager so it also works on Huawei devices without Google services.
 */
public class ShiftTrackingService extends Service {

    public static final String ACTION_START = "org.hydorwater.erp.action.START_SHIFT_TRACKING";
    public static final String ACTION_STOP = "org.hydorwater.erp.action.STOP_SHIFT_TRACKING";
    static final String PREFS = "hydor_shift";
    static final String QUEUE_FILE = "hydor_points.jsonl";
    private static final String CHANNEL_ID = "hydor_shift_tracking";
    private static final int NOTIF_ID = 4201;
    private static final long INTERVAL_MS = 20_000L;
    private static final long GPS_FRESH_MS = 30_000L; // ignore coarse network fixes while GPS is delivering
    private static final int BATCH = 60;              // server limit per request
    private static final int MAX_QUEUE = 4000;        // a full day of 20-second points
    private static final long MAX_AGE_MS = 24 * 3600_000L; // the server refuses older points

    private LocationManager lm;
    private PowerManager.WakeLock wakeLock;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService io = Executors.newSingleThreadExecutor();
    private final ArrayDeque<JSONObject> pending = new ArrayDeque<>(); // io thread only
    private boolean loaded = false;                                    // io thread only
    private boolean registered = false;
    private long lastGpsAt = -GPS_FRESH_MS;
    private long lastPointAt = 0;

    private final LocationListener listener = new LocationListener() {
        @Override public void onLocationChanged(Location location) { accept(location); }
        @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
        @Override public void onProviderEnabled(String provider) { }
        @Override public void onProviderDisabled(String provider) { }
    };

    /** Stops a shift left open past midnight and retries uploads when no new fix arrives. */
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            if (!prefs().getBoolean("active", false) || !ammanDate(System.currentTimeMillis()).equals(prefs().getString("shiftDate", ""))) {
                prefs().edit().putBoolean("active", false).apply();
                shutdown();
                return;
            }
            io.execute(ShiftTrackingService.this::flush);
            main.postDelayed(this, 60_000L);
        }
    };

    static String ammanDate(long epochMs) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("Asia/Amman"));
        return f.format(new Date(epochMs));
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        boolean stop = intent != null && ACTION_STOP.equals(intent.getAction());
        if (stop || !prefs().getBoolean("active", false)) {
            shutdown();
            return START_NOT_STICKY;
        }
        if (!goForeground()) {
            stopSelf();
            return START_NOT_STICKY;
        }
        acquireWakeLock();
        registerProviders();
        main.removeCallbacks(tick);
        main.post(tick);
        return START_STICKY; // survive process reclaim; re-checks prefs on restart
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    private boolean goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (nm != null && Build.VERSION.SDK_INT >= 26) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "تتبع الوردية", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("إشعار أثناء الوردية فقط — يتوقف عند تسجيل الانصراف");
            nm.createNotificationChannel(ch);
        }
        Notification n = new NotificationCompat.Builder(this, CHANNEL_ID)
                .setSmallIcon(getApplicationInfo().icon)
                .setContentTitle("وردية العمل نشطة")
                .setContentText("يتم تتبع موقعك خلال الوردية — يتوقف عند تسجيل الانصراف")
                .setOngoing(true)
                .setCategory(NotificationCompat.CATEGORY_SERVICE)
                .build();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ServiceCompat.startForeground(this, NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIF_ID, n);
            }
            return true;
        } catch (RuntimeException e) {
            return false; // location permission was withdrawn; the app's lock screen will say so
        }
    }

    private void acquireWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) return;
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm == null) return;
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hydor:shift");
        wakeLock.acquire(MAX_AGE_MS);
    }

    private void registerProviders() {
        if (registered) return;
        if (lm == null) lm = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (lm == null) return;
        for (String p : new String[]{LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER}) {
            try {
                lm.requestLocationUpdates(p, INTERVAL_MS, 0f, listener, Looper.getMainLooper());
                registered = true;
            } catch (SecurityException | IllegalArgumentException e) {
                // provider missing or permission withdrawn; the other provider may still work
            }
        }
    }

    private void accept(Location location) {
        if (location == null) return;
        long now = SystemClock.elapsedRealtime();
        if (LocationManager.GPS_PROVIDER.equals(location.getProvider())) lastGpsAt = now;
        else if (now - lastGpsAt < GPS_FRESH_MS) return;
        if (lastPointAt != 0 && now - lastPointAt < INTERVAL_MS - 2000L) return;
        lastPointAt = now;
        io.execute(() -> {
            load();
            try {
                JSONObject p = new JSONObject();
                // The id is fixed here so that a retried upload is recognised as the same point.
                p.put("id", "shift-" + location.getTime() + "-" + Integer.toHexString((int) now));
                p.put("latitude", location.getLatitude());
                p.put("longitude", location.getLongitude());
                if (location.hasAccuracy()) p.put("accuracy", Math.round(location.getAccuracy()));
                if (location.hasSpeed()) p.put("speed", location.getSpeed());
                if (location.hasBearing()) p.put("heading", location.getBearing());
                p.put("recordedAt", isoUtc(location.getTime()));
                p.put("at", location.getTime());
                pending.addLast(p);
                while (pending.size() > MAX_QUEUE) pending.pollFirst();
                save();
            } catch (JSONException e) {
                return;
            }
            flush();
        });
    }

    /** POST queued points to the ERP, oldest first. Runs on the io thread. */
    private void flush() {
        load();
        long cutoff = System.currentTimeMillis() - MAX_AGE_MS;
        while (!pending.isEmpty() && pending.peekFirst().optLong("at") < cutoff) pending.pollFirst();
        String base = prefs().getString("apiBase", "");
        String token = prefs().getString("token", "");
        if (base == null || base.trim().isEmpty() || token == null || token.isEmpty()) return;
        // Bounded: a long offline backlog drains over several passes, not in one burst.
        for (int pass = 0; pass < 10 && !pending.isEmpty(); pass++) {
            List<JSONObject> batch = new ArrayList<>();
            for (JSONObject p : pending) {
                batch.add(p);
                if (batch.size() == BATCH) break;
            }
            int code = post(base, token, batch);
            if ((code >= 200 && code < 300) || code == 400) {
                for (int i = 0; i < batch.size(); i++) pending.pollFirst();
                save();
            } else if (code == 403) {
                // Consent is missing or was withdrawn: these points must not be kept or sent later.
                pending.clear();
                save();
                return;
            } else if (code == 409) {
                // "Outside your recorded shift": the check-in may not have reached the server yet.
                // Keep the points, but let newer ones go first; they expire after a day.
                for (int i = 0; i < batch.size(); i++) pending.addLast(pending.pollFirst());
                save();
                return;
            } else {
                return; // offline, server error, or a sign-in that the app will renew when opened
            }
        }
    }

    private int post(String base, String token, List<JSONObject> batch) {
        HttpURLConnection c = null;
        try {
            byte[] body = new JSONObject().put("points", new JSONArray(batch)).toString().getBytes(StandardCharsets.UTF_8);
            c = (HttpURLConnection) new URL(base.trim().replaceAll("/+$", "") + "/locations/batch").openConnection();
            c.setRequestMethod("POST");
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setDoOutput(true);
            c.setRequestProperty("Content-Type", "application/json");
            c.setRequestProperty("Authorization", "Bearer " + token);
            try (OutputStream os = c.getOutputStream()) {
                os.write(body);
            }
            return c.getResponseCode();
        } catch (IOException | JSONException e) {
            return 0;
        } finally {
            if (c != null) c.disconnect();
        }
    }

    private void load() {
        if (loaded) return;
        loaded = true;
        File f = new File(getFilesDir(), QUEUE_FILE);
        if (!f.exists()) return;
        try (BufferedReader r = new BufferedReader(new InputStreamReader(new FileInputStream(f), StandardCharsets.UTF_8))) {
            String line;
            while ((line = r.readLine()) != null) {
                try {
                    pending.addLast(new JSONObject(line));
                } catch (JSONException e) {
                    // a line cut off by a sudden shutdown
                }
            }
        } catch (IOException e) {
            // unreadable queue: carry on with new points
        }
    }

    private void save() {
        File target = new File(getFilesDir(), QUEUE_FILE);
        File tmp = new File(getFilesDir(), QUEUE_FILE + ".tmp");
        try (FileOutputStream out = new FileOutputStream(tmp)) {
            for (JSONObject p : pending) out.write((p.toString() + "\n").getBytes(StandardCharsets.UTF_8));
        } catch (IOException e) {
            return;
        }
        if (!tmp.renameTo(target)) tmp.delete();
    }

    private static String isoUtc(long epochMs) {
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US);
        f.setTimeZone(TimeZone.getTimeZone("UTC"));
        return f.format(new Date(epochMs));
    }

    private void release() {
        main.removeCallbacks(tick);
        try {
            if (lm != null) lm.removeUpdates(listener);
        } catch (SecurityException e) { }
        registered = false;
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
    }

    private void shutdown() {
        release();
        io.execute(this::flush); // last points of the shift; anything left is kept for next time
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        release();
        io.shutdown(); // lets the queued flush finish
        super.onDestroy();
    }
}
