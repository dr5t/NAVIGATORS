package app.xmaps.nav;

import org.junit.Test;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import static org.junit.Assert.*;

public class XMapsServiceStateTest {

    @Test
    public void foregroundServiceInitiallyStopped() {
        assertFalse(XMapsNavigationService.isRunning());
    }

    @Test
    public void globalTtsMuteStateTogglesCleanly() {
        XMapsTtsPlugin.setGlobalMuted(true);
        assertTrue(XMapsTtsPlugin.isGlobalMuted());
        XMapsTtsPlugin.setGlobalMuted(false);
        assertFalse(XMapsTtsPlugin.isGlobalMuted());
    }

    @Test
    public void notificationActionsDispatchToDelegateCorrectly() {
        AtomicReference<Boolean> mutedOut = new AtomicReference<>(null);
        AtomicBoolean ended = new AtomicBoolean(false);
        XMapsNavigationService.ActionDelegate delegate = new XMapsNavigationService.ActionDelegate() {
            @Override
            public void onToggleMute(boolean muted) {
                mutedOut.set(muted);
            }

            @Override
            public void onEndNavigation() {
                ended.set(true);
            }
        };

        boolean mutedAfterFirstToggle = XMapsNavigationService.applyControlAction(
            XMapsNavigationService.ACTION_TOGGLE_MUTE, false, delegate
        );
        assertTrue(mutedAfterFirstToggle);
        assertEquals(Boolean.TRUE, mutedOut.get());

        boolean mutedAfterSecondToggle = XMapsNavigationService.applyControlAction(
            XMapsNavigationService.ACTION_TOGGLE_MUTE, mutedAfterFirstToggle, delegate
        );
        assertFalse(mutedAfterSecondToggle);
        assertEquals(Boolean.FALSE, mutedOut.get());

        XMapsNavigationService.applyControlAction(XMapsNavigationService.ACTION_END_NAV, false, delegate);
        assertTrue(ended.get());
        assertFalse(XMapsNavigationService.isRunning());
    }

    @Test
    public void notificationThrottleAndLockscreenRedactionBehaveCorrectly() {
        assertFalse(XMapsNavigationService.shouldPostNotification(false, "sig1", "sig0", 5000L, 0L, true));
        assertFalse(XMapsNavigationService.shouldPostNotification(true, "sig1", "sig1", 5000L, 0L, true));
        assertFalse(XMapsNavigationService.shouldPostNotification(true, "sig2", "sig1", 1400L, 1000L, false));
        assertTrue(XMapsNavigationService.shouldPostNotification(true, "sig2", "sig1", 1400L, 1000L, true));
        assertTrue(XMapsNavigationService.shouldPostNotification(true, "sig2", "sig1", 2000L, 1000L, false));

        assertEquals("X MAPS · 200 m · Turn right", XMapsNavigationService.formatNotificationTitle("200 m", "Turn right"));
        assertEquals(
            "1.2 km · 4 min · AI Dead Reckoning",
            XMapsNavigationService.formatNotificationBody("1.2 km", "4 min", "AI Dead Reckoning", "Home", false)
        );
        assertEquals(
            "1.2 km · 4 min · GPS Active · Office",
            XMapsNavigationService.formatNotificationBody("1.2 km", "4 min", "GPS Active", "Office", true)
        );
    }

    @Test
    public void backgroundSensorContinuityAndAzimuthNormalization() {
        assertFalse(XMapsNativePlugin.shouldRunSensorsInBackground(false, true, true));
        assertFalse(XMapsNativePlugin.shouldRunSensorsInBackground(true, false, true));
        assertFalse(XMapsNativePlugin.shouldRunSensorsInBackground(true, true, false));
        assertTrue(XMapsNativePlugin.shouldRunSensorsInBackground(true, true, true));

        assertEquals(100000, XMapsNativePlugin.resolveBatchLatencyUs(true));
        assertEquals(0, XMapsNativePlugin.resolveBatchLatencyUs(false));

        float normalized = XMapsNativePlugin.normalizeAzimuthRad((float) (-Math.PI / 2.0));
        assertEquals((float) (1.5 * Math.PI), normalized, 1e-4f);
        assertEquals(0.5f, XMapsNativePlugin.normalizeAzimuthRad(0.5f), 1e-5f);
    }

    @Test
    public void ttsSpeakAndPendingQueueRespectMuteAndReadiness() {
        assertFalse(XMapsTtsPlugin.shouldSpeakNow(true, true, "Turn left"));
        assertFalse(XMapsTtsPlugin.shouldSpeakNow(false, false, "Turn left"));
        assertFalse(XMapsTtsPlugin.shouldSpeakNow(false, true, ""));
        assertTrue(XMapsTtsPlugin.shouldSpeakNow(false, true, "Turn left"));

        assertFalse(XMapsTtsPlugin.shouldQueuePendingSpeech(true, false, "Turn left"));
        assertFalse(XMapsTtsPlugin.shouldQueuePendingSpeech(false, true, "Turn left"));
        assertTrue(XMapsTtsPlugin.shouldQueuePendingSpeech(false, false, "Turn left"));
    }
}
