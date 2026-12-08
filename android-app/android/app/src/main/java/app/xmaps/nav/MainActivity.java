package app.xmaps.nav;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(XMapsNativePlugin.class);
        registerPlugin(XMapsTtsPlugin.class);
        super.onCreate(savedInstanceState);
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new SystemUiBridge(), "XMapsSystemUi");
        }
    }

    private class SystemUiBridge {
        @JavascriptInterface
        public void setDarkTheme(final boolean dark) {
            runOnUiThread(() -> {
                Window w = getWindow();
                if (w == null) return;
                int bgColor = Color.parseColor(dark ? "#15191E" : "#FFFFFF");
                w.setStatusBarColor(bgColor);
                w.setNavigationBarColor(bgColor);
                View decor = w.getDecorView();
                WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(w, decor);
                if (controller != null) {
                    controller.setAppearanceLightStatusBars(!dark);
                    controller.setAppearanceLightNavigationBars(!dark);
                }
            });
        }
    }
}
