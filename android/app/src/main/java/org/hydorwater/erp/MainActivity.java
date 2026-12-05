package org.hydorwater.erp;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(HydorUpdaterPlugin.class);
        registerPlugin(HydorShiftPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
