package app.xmaps.nav;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.util.ArrayList;

@CapacitorPlugin(
    name = "XMapsSpeech",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone")
    }
)
public class XMapsSpeechPlugin extends Plugin {

    private SpeechRecognizer recognizer;
    private boolean listening = false;

    private boolean hasMicPermission() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isOnDeviceAvailable(Context ctx) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                return SpeechRecognizer.isOnDeviceRecognitionAvailable(ctx);
            } catch (Throwable ignored) {
                return false;
            }
        }
        return false;
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        Context ctx = getContext();
        JSObject res = new JSObject();
        res.put("available", SpeechRecognizer.isRecognitionAvailable(ctx));
        res.put("onDeviceSupported", isOnDeviceAvailable(ctx));
        res.put("permissionGranted", hasMicPermission());
        call.resolve(res);
    }

    @PluginMethod
    public void checkMicPermission(PluginCall call) {
        JSObject res = new JSObject();
        res.put("granted", hasMicPermission());
        call.resolve(res);
    }

    @PluginMethod
    public void requestMicPermission(PluginCall call) {
        if (hasMicPermission()) {
            JSObject res = new JSObject();
            res.put("granted", true);
            call.resolve(res);
            return;
        }
        requestPermissionForAlias("microphone", call, "micPermissionCallback");
    }

    @PermissionCallback
    private void micPermissionCallback(PluginCall call) {
        boolean granted = getPermissionState("microphone") == PermissionState.GRANTED || hasMicPermission();
        JSObject res = new JSObject();
        res.put("granted", granted);
        call.resolve(res);
    }

    @PluginMethod
    public void startListening(PluginCall call) {
        if (!hasMicPermission()) {
            call.reject("microphone_permission_denied");
            return;
        }
        Context ctx = getContext();
        if (!SpeechRecognizer.isRecognitionAvailable(ctx) && !isOnDeviceAvailable(ctx)) {
            call.reject("speech_unavailable");
            return;
        }
        final String lang = call.getString("lang", "en-IN");
        final boolean preferOffline = call.getBoolean("preferOffline", true);

        if (getActivity() == null) {
            call.reject("activity_unavailable");
            return;
        }

        getActivity().runOnUiThread(() -> {
            destroyRecognizerOnUi();
            boolean usingOnDevice = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && preferOffline && isOnDeviceAvailable(ctx)) {
                try {
                    recognizer = SpeechRecognizer.createOnDeviceSpeechRecognizer(ctx);
                    usingOnDevice = true;
                } catch (Throwable ignored) {
                    recognizer = null;
                }
            }
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(ctx);
            }
            if (recognizer == null) {
                call.reject("recognizer_init_failed");
                return;
            }
            recognizer.setRecognitionListener(new RecognitionListener() {
                @Override public void onReadyForSpeech(Bundle params) {
                    JSObject ev = new JSObject();
                    ev.put("listening", true);
                    notifyListeners("speechState", ev);
                }
                @Override public void onBeginningOfSpeech() {}
                @Override public void onRmsChanged(float rmsdB) {}
                @Override public void onBufferReceived(byte[] buffer) {}
                @Override public void onEndOfSpeech() {}
                @Override public void onError(int error) {
                    listening = false;
                    JSObject ev = new JSObject();
                    ev.put("code", error);
                    ev.put("message", mapErrorCode(error));
                    notifyListeners("speechError", ev);
                    destroyRecognizerOnUi();
                }
                @Override public void onResults(Bundle results) {
                    listening = false;
                    ArrayList<String> matches = results != null
                        ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        : null;
                    float[] scores = results != null
                        ? results.getFloatArray(SpeechRecognizer.CONFIDENCE_SCORES)
                        : null;
                    String best = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
                    JSObject ev = new JSObject();
                    ev.put("text", best);
                    if (scores != null && scores.length > 0 && scores[0] >= 0f) {
                        ev.put("confidence", scores[0]);
                    }
                    notifyListeners("speechResult", ev);
                    destroyRecognizerOnUi();
                }
                @Override public void onPartialResults(Bundle partialResults) {
                    ArrayList<String> matches = partialResults != null
                        ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        : null;
                    if (matches != null && !matches.isEmpty()) {
                        JSObject ev = new JSObject();
                        ev.put("text", matches.get(0));
                        notifyListeners("speechPartial", ev);
                    }
                }
                @Override public void onEvent(int eventType, Bundle params) {}
            });

            Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang != null ? lang : "en-IN");
            intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang != null ? lang : "en-IN");
            intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
            intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 3);
            intent.putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, preferOffline);

            try {
                listening = true;
                recognizer.startListening(intent);
                JSObject res = new JSObject();
                res.put("started", true);
                res.put("usingOnDevice", usingOnDevice);
                call.resolve(res);
            } catch (Exception e) {
                listening = false;
                destroyRecognizerOnUi();
                call.reject(e.getMessage() != null ? e.getMessage() : "start_failed");
            }
        });
    }

    @PluginMethod
    public void stopListening(PluginCall call) {
        if (getActivity() != null) {
            getActivity().runOnUiThread(() -> {
                if (recognizer != null && listening) {
                    try {
                        recognizer.stopListening();
                        recognizer.cancel();
                    } catch (Throwable ignored) {}
                }
                destroyRecognizerOnUi();
            });
        }
        JSObject res = new JSObject();
        res.put("stopped", true);
        call.resolve(res);
    }

    private void destroyRecognizerOnUi() {
        listening = false;
        if (recognizer != null) {
            try {
                recognizer.cancel();
                recognizer.destroy();
            } catch (Throwable ignored) {}
            recognizer = null;
        }
        JSObject ev = new JSObject();
        ev.put("listening", false);
        notifyListeners("speechState", ev);
    }

    private static String mapErrorCode(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_AUDIO: return "Audio recording error";
            case SpeechRecognizer.ERROR_CLIENT: return "Recognition cancelled";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "Microphone permission denied";
            case SpeechRecognizer.ERROR_NETWORK:
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "Network required for this language";
            case SpeechRecognizer.ERROR_NO_MATCH: return "No speech matched";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: return "Recognizer busy";
            case SpeechRecognizer.ERROR_SERVER: return "Speech service unavailable";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "No speech detected";
            default: return "Speech recognition failed";
        }
    }

    @Override
    protected void handleOnPause() {
        if (getActivity() != null) {
            getActivity().runOnUiThread(this::destroyRecognizerOnUi);
        }
        super.handleOnPause();
    }

    @Override
    protected void handleOnDestroy() {
        if (getActivity() != null) {
            getActivity().runOnUiThread(this::destroyRecognizerOnUi);
        }
        super.handleOnDestroy();
    }
}
