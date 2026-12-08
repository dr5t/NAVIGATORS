package app.xmaps.nav;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(XMapsNativePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
