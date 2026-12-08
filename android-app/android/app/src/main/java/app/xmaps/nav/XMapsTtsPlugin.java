package app.xmaps.nav;

import android.content.Context;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.Voice;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Locale;
import java.util.Set;

@CapacitorPlugin(name = "XMapsTts")
public class XMapsTtsPlugin extends Plugin implements TextToSpeech.OnInitListener {

    private TextToSpeech engine;
    private boolean ready = false;

    @Override
    public void load() {
        Context ctx = getContext();
        engine = new TextToSpeech(ctx.getApplicationContext(), this);
    }

    @Override
    public void onInit(int status) {
        if (status != TextToSpeech.SUCCESS || engine == null) {
            return;
        }
        engine.setLanguage(Locale.getDefault());
        ready = true;
    }

    @PluginMethod
    public void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (text == null || text.isEmpty() || engine == null || !ready) {
            call.resolve();
            return;
        }
        engine.stop();
        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "xmaps");
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        if (engine != null) engine.stop();
        call.resolve();
    }

    @PluginMethod
    public void getVoices(PluginCall call) {
        JSArray list = new JSArray();
        if (engine != null && ready) {
            Set<Voice> voices = engine.getVoices();
            if (voices != null) {
                for (Voice voice : voices) {
                    if (voice.getLocale() == null) continue;
                    JSObject item = new JSObject();
                    item.put("id", voice.getName());
                    item.put("locale", voice.getLocale().toLanguageTag());
                    item.put("networkRequired", voice.isNetworkConnectionRequired());
                    list.put(item);
                }
            }
        }
        JSObject result = new JSObject();
        result.put("voices", list);
        call.resolve(result);
    }

    @PluginMethod
    public void setVoice(PluginCall call) {
        String id = call.getString("voiceId", "");
        if (engine != null && ready && id != null && !id.isEmpty()) {
            Set<Voice> voices = engine.getVoices();
            if (voices != null) {
                for (Voice voice : voices) {
                    if (voice.getName().equals(id)) {
                        engine.setVoice(voice);
                        break;
                    }
                }
            }
        }
        call.resolve();
    }

    @Override
    protected void handleOnDestroy() {
        if (engine != null) {
            engine.stop();
            engine.shutdown();
            engine = null;
        }
        ready = false;
        super.handleOnDestroy();
    }
}
