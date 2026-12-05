package org.hydorwater.erp;

import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

/**
 * In-app self updater bridge:
 *  - getAppInfo(): native version code/name so the web layer can compare with the published version.json
 *  - installApk(path): hands a downloaded APK to the system installer via the app FileProvider
 */
@CapacitorPlugin(name = "HydorUpdater")
public class HydorUpdaterPlugin extends Plugin {

    @PluginMethod
    public void getAppInfo(PluginCall call) {
        try {
            PackageManager pm = getContext().getPackageManager();
            PackageInfo pi = pm.getPackageInfo(getContext().getPackageName(), 0);
            JSObject ret = new JSObject();
            ret.put("packageName", pi.packageName);
            ret.put("versionName", pi.versionName);
            long vc = Build.VERSION.SDK_INT >= 28 ? pi.getLongVersionCode() : (long) pi.versionCode;
            ret.put("versionCode", vc);
            call.resolve(ret);
        } catch (PackageManager.NameNotFoundException e) {
            call.reject("package not found");
        }
    }

    @PluginMethod
    public void installApk(PluginCall call) {
        String path = call.getString("path");
        if (path == null || path.isEmpty()) {
            call.reject("path required");
            return;
        }
        if (path.startsWith("file://")) path = path.substring("file://".length());
        File apk = new File(path);
        if (!apk.exists()) {
            call.reject("apk not found: " + path);
            return;
        }
        Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", apk);
        Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE);
        intent.setData(uri);
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        getActivity().startActivity(intent);
        call.resolve();
    }
}
