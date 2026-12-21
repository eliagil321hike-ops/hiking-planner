package io.github.eliagil321hikeops.topo3d;

import android.os.Bundle;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(OfflinePacksPlugin.class);   // A3 (D-088): offline region packs (site/offline.js)
        super.onCreate(savedInstanceState);
    }
}
