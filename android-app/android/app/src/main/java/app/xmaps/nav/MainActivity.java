package app.xmaps.nav;

import android.graphics.Color;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private boolean handlingBack = false;

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(XMapsNativePlugin.class);
        registerPlugin(XMapsTtsPlugin.class);
        registerPlugin(XMapsSpeechPlugin.class);
        super.onCreate(savedInstanceState);
        View content = findViewById(android.R.id.content);
        if (content != null) {
            ViewCompat.setOnApplyWindowInsetsListener(content, (v, insets) -> {
                Insets bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars()
                        | WindowInsetsCompat.Type.displayCutout()
                        | WindowInsetsCompat.Type.ime()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsetsCompat.CONSUMED;
            });
            ViewCompat.requestApplyInsets(content);
        }
        if (getBridge() != null && getBridge().getWebView() != null) {
            getBridge().getWebView().addJavascriptInterface(new SystemUiBridge(), "XMapsSystemUi");
        }
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (!handlingBack && getBridge() != null && getBridge().getWebView() != null) {
                    handlingBack = true;
                    getBridge().getWebView().evaluateJavascript(
                        "window.__xmapsHandleBack ? Boolean(window.__xmapsHandleBack()) : false",
                        result -> {
                            handlingBack = false;
                            if (!"true".equals(result)) {
                                setEnabled(false);
                                getOnBackPressedDispatcher().onBackPressed();
                                setEnabled(true);
                            }
                        }
                    );
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                    setEnabled(true);
                }
            }
        });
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
                if (decor != null) decor.setBackgroundColor(bgColor);
                View content = findViewById(android.R.id.content);
                if (content != null) content.setBackgroundColor(bgColor);
                WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(w, decor);
                if (controller != null) {
                    controller.setAppearanceLightStatusBars(!dark);
                    controller.setAppearanceLightNavigationBars(!dark);
                }
            });
        }
    }
}
