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
    private volatile boolean ready = false;
    private String pendingText = null;

    @Override
    public void load() {
        Context ctx = getContext();
        engine = new TextToSpeech(ctx.getApplicationContext(), this);
    }

    @Override
    public synchronized void onInit(int status) {
        if (status != TextToSpeech.SUCCESS || engine == null) {
            return;
        }
        int langRes = engine.setLanguage(Locale.getDefault());
        if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
            engine.setLanguage(Locale.US);
        }
        ready = true;
        if (pendingText != null && !pendingText.isEmpty()) {
            flushSpeak(pendingText);
            pendingText = null;
        }
    }

    private void flushSpeak(String text) {
        if (engine == null || text == null || text.isEmpty()) return;
        engine.stop();
        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "xmaps");
    }

    @PluginMethod
    public synchronized void speak(PluginCall call) {
        String text = call.getString("text", "");
        String lang = call.getString("lang", "");
        if (text == null || text.isEmpty() || engine == null) {
            call.resolve();
            return;
        }
        if (ready && lang != null && !lang.isEmpty()) {
            Locale loc = Locale.forLanguageTag(lang);
            if (loc != null) {
                int r = engine.setLanguage(loc);
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                    engine.setLanguage(Locale.forLanguageTag("hi".equalsIgnoreCase(loc.getLanguage()) ? "hi-IN" : "en-IN"));
                }
            }
        }
        if (!ready) {
            pendingText = text;
            call.resolve();
            return;
        }
        pendingText = null;
        flushSpeak(text);
        call.resolve();
    }

    @PluginMethod
    public synchronized void stop(PluginCall call) {
        pendingText = null;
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
    protected synchronized void handleOnDestroy() {
        pendingText = null;
        ready = false;
        if (engine != null) {
            engine.stop();
            engine.shutdown();
            engine = null;
        }
        super.handleOnDestroy();
    }
}
