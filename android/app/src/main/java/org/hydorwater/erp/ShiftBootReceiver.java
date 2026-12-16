package org.hydorwater.erp;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import androidx.core.content.ContextCompat;

/** Resumes tracking when the phone restarts in the middle of a shift. */
public class ShiftBootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;
        SharedPreferences p = context.getSharedPreferences(ShiftTrackingService.PREFS, Context.MODE_PRIVATE);
        if (!p.getBoolean("active", false)
                || !ShiftTrackingService.ammanDate(System.currentTimeMillis()).equals(p.getString("shiftDate", ""))) return;
        Intent i = new Intent(context, ShiftTrackingService.class);
        i.setAction(ShiftTrackingService.ACTION_START);
        try {
            ContextCompat.startForegroundService(context, i);
        } catch (RuntimeException e) {
            // Android refused a background start; opening the app resumes the shift.
        }
    }
}
