package app.xmaps.nav;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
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

    private static volatile boolean sGlobalMuted = false;
    private static volatile XMapsTtsPlugin sInstance = null;

    private TextToSpeech engine;
    private AudioManager audioManager;
    private AudioFocusRequest audioFocusRequest;
    private volatile boolean ready = false;
    private String pendingText = null;
    private final AudioManager.OnAudioFocusChangeListener focusListener = focusChange -> {};

    public static void setGlobalMuted(boolean muted) {
        sGlobalMuted = muted;
        XMapsTtsPlugin inst = sInstance;
        if (inst != null && muted) {
            inst.stopInternal();
        }
    }

    public static boolean isGlobalMuted() {
        return sGlobalMuted;
    }

    @Override
    public void load() {
        sInstance = this;
        Context ctx = getContext().getApplicationContext();
        audioManager = (AudioManager) ctx.getSystemService(Context.AUDIO_SERVICE);
        engine = new TextToSpeech(ctx, this);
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
        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
            }

            @Override
            public void onDone(String utteranceId) {
                abandonFocus();
            }

            @Override
            public void onError(String utteranceId) {
                abandonFocus();
            }

            @Override
            public void onStop(String utteranceId, boolean interrupted) {
                abandonFocus();
            }
        });
        ready = true;
        if (!sGlobalMuted && pendingText != null && !pendingText.isEmpty()) {
            flushSpeak(pendingText);
        }
        pendingText = null;
    }

    private void requestTransientFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (audioFocusRequest == null) {
                AudioAttributes attrs = new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build();
                audioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                    .setAudioAttributes(attrs)
                    .setOnAudioFocusChangeListener(focusListener)
                    .build();
            }
            audioManager.requestAudioFocus(audioFocusRequest);
        } else {
            audioManager.requestAudioFocus(
                focusListener,
                AudioManager.STREAM_MUSIC,
                AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK
            );
        }
    }

    private void abandonFocus() {
        if (audioManager == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (audioFocusRequest != null) {
                audioManager.abandonAudioFocusRequest(audioFocusRequest);
            }
        } else {
            audioManager.abandonAudioFocus(focusListener);
        }
    }

    private void flushSpeak(String text) {
        if (engine == null || text == null || text.isEmpty() || sGlobalMuted) return;
        engine.stop();
        requestTransientFocus();
        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f);
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, params, "xmaps");
    }

    private synchronized void stopInternal() {
        pendingText = null;
        if (engine != null) engine.stop();
        abandonFocus();
    }

    static boolean shouldSpeakNow(boolean globalMuted, boolean engineReady, String text) {
        return !globalMuted && engineReady && text != null && !text.isEmpty();
    }

    static boolean shouldQueuePendingSpeech(boolean globalMuted, boolean engineReady, String text) {
        return !globalMuted && !engineReady && text != null && !text.isEmpty();
    }

    @PluginMethod
    public synchronized void speak(PluginCall call) {
        String text = call.getString("text", "");
        if (engine == null || sGlobalMuted || text == null || text.isEmpty()) {
            call.resolve();
            return;
        }
        String lang = call.getString("lang", "");
        if (ready && lang != null && !lang.isEmpty()) {
            Locale loc = Locale.forLanguageTag(lang);
            if (loc != null) {
                int r = engine.setLanguage(loc);
                if (r == TextToSpeech.LANG_MISSING_DATA || r == TextToSpeech.LANG_NOT_SUPPORTED) {
                    engine.setLanguage(Locale.forLanguageTag("hi".equalsIgnoreCase(loc.getLanguage()) ? "hi-IN" : "en-IN"));
                }
            }
        }
        if (shouldQueuePendingSpeech(sGlobalMuted, ready, text)) {
            pendingText = text;
            call.resolve();
            return;
        }
        pendingText = null;
        if (shouldSpeakNow(sGlobalMuted, ready, text)) {
            flushSpeak(text);
        }
        call.resolve();
    }

    @PluginMethod
    public synchronized void stop(PluginCall call) {
        stopInternal();
        call.resolve();
    }

    @PluginMethod
    public synchronized void setMuted(PluginCall call) {
        boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));
        sGlobalMuted = muted;
        if (muted) stopInternal();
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
        stopInternal();
        ready = false;
        if (engine != null) {
            engine.shutdown();
            engine = null;
        }
        if (sInstance == this) sInstance = null;
        super.handleOnDestroy();
    }
}
