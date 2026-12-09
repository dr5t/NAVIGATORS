package app.xmaps.nav;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import android.provider.Settings;

import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;

public class XMapsNavigationService extends Service {

    public static final String CHANNEL_ID = "xmaps_navigation";
    public static final int NOTIFICATION_ID = 4101;
    public static final String ACTION_START = "app.xmaps.nav.action.START";
    public static final String ACTION_UPDATE = "app.xmaps.nav.action.UPDATE";
    public static final String ACTION_STOP = "app.xmaps.nav.action.STOP";
    public static final String ACTION_TOGGLE_MUTE = "app.xmaps.nav.action.TOGGLE_MUTE";
    public static final String ACTION_END_NAV = "app.xmaps.nav.action.END_NAV";

    public static final String EXTRA_MANEUVER = "maneuver";
    public static final String EXTRA_MANEUVER_DIST = "maneuverDistance";
    public static final String EXTRA_REM_DIST = "remainingDistance";
    public static final String EXTRA_REM_TIME = "remainingTime";
    public static final String EXTRA_POS_MODE = "positioningMode";
    public static final String EXTRA_DEST = "destination";
    public static final String EXTRA_MUTED = "muted";
    public static final String EXTRA_HIDE_DEST = "hideDestination";

    private static final long WAKELOCK_TIMEOUT_MS = 4L * 60L * 60L * 1000L;
    private static final long MIN_NOTIFY_INTERVAL_MS = 900L;

    public interface ActionDelegate {
        void onToggleMute(boolean muted);
        void onEndNavigation();
    }

    private static volatile boolean sRunning = false;
    private static volatile ActionDelegate sDelegate = null;

    private PowerManager.WakeLock wakeLock;
    private NotificationManager notificationManager;
    private long lastNotifyAt = 0L;
    private String lastSignature = "";

    private String maneuver = "Follow route";
    private String maneuverDistance = "--";
    private String remainingDistance = "--";
    private String remainingTime = "--";
    private String positioningMode = "GPS Active";
    private String destination = "";
    private boolean muted = false;
    private boolean hideDest = false;

    public static boolean isRunning() {
        return sRunning;
    }

    static boolean shouldPostNotification(boolean running, String signature, String prevSignature, long nowMs, long prevNotifyAtMs, boolean force) {
        if (!running || signature == null) return false;
        return !signature.equals(prevSignature) && (force || (nowMs - prevNotifyAtMs >= MIN_NOTIFY_INTERVAL_MS));
    }

    static String formatNotificationTitle(String distance, String maneuverText) {
        return "X MAPS · " + distance + " · " + maneuverText;
    }

    static String formatNotificationBody(String remDist, String remTime, String posMode, String dest, boolean showDest) {
        String baseBody = remDist + " · " + remTime + " · " + posMode;
        return (showDest && dest != null && !dest.isEmpty()) ? baseBody + " · " + dest : baseBody;
    }

    static boolean applyControlAction(String action, boolean currentMuted, ActionDelegate delegate) {
        if (ACTION_END_NAV.equals(action)) {
            sRunning = false;
            if (delegate != null) delegate.onEndNavigation();
            return currentMuted;
        }
        if (ACTION_STOP.equals(action)) {
            sRunning = false;
            return currentMuted;
        }
        if (ACTION_TOGGLE_MUTE.equals(action)) {
            boolean nextMuted = !currentMuted;
            if (delegate != null) delegate.onToggleMute(nextMuted);
            return nextMuted;
        }
        return currentMuted;
    }

    public static void setDelegate(ActionDelegate delegate) {
        sDelegate = delegate;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        notificationManager = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        ensureChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopForegroundNavigation();
            return START_NOT_STICKY;
        }
        String action = intent.getAction();
        if (ACTION_STOP.equals(action)) {
            applyControlAction(action, muted, null);
            stopForegroundNavigation();
            return START_NOT_STICKY;
        }
        if (ACTION_END_NAV.equals(action)) {
            ActionDelegate d = sDelegate;
            stopForegroundNavigation();
            if (d != null) d.onEndNavigation();
            return START_NOT_STICKY;
        }
        if (ACTION_TOGGLE_MUTE.equals(action)) {
            muted = applyControlAction(action, muted, sDelegate);
            postNotification(true);
            return START_NOT_STICKY;
        }

        readExtras(intent.getExtras());
        if (ACTION_START.equals(action) || !sRunning) {
            sRunning = true;
            acquireWakeLock();
            Notification n = buildNotification();
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                ServiceCompat.startForeground(this, NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIFICATION_ID, n);
            }
            lastNotifyAt = android.os.SystemClock.elapsedRealtime();
            lastSignature = buildSignature();
            return START_NOT_STICKY;
        }

        if (ACTION_UPDATE.equals(action) && sRunning) {
            postNotification(false);
        }
        return START_NOT_STICKY;
    }

    private void readExtras(@Nullable Bundle extras) {
        if (extras == null) return;
        if (extras.containsKey(EXTRA_MANEUVER)) maneuver = nonEmpty(extras.getString(EXTRA_MANEUVER), "Follow route");
        if (extras.containsKey(EXTRA_MANEUVER_DIST)) maneuverDistance = nonEmpty(extras.getString(EXTRA_MANEUVER_DIST), "--");
        if (extras.containsKey(EXTRA_REM_DIST)) remainingDistance = nonEmpty(extras.getString(EXTRA_REM_DIST), "--");
        if (extras.containsKey(EXTRA_REM_TIME)) remainingTime = nonEmpty(extras.getString(EXTRA_REM_TIME), "--");
        if (extras.containsKey(EXTRA_POS_MODE)) positioningMode = nonEmpty(extras.getString(EXTRA_POS_MODE), "GPS Active");
        if (extras.containsKey(EXTRA_DEST)) destination = nonEmpty(extras.getString(EXTRA_DEST), "");
        if (extras.containsKey(EXTRA_MUTED)) muted = extras.getBoolean(EXTRA_MUTED, muted);
        if (extras.containsKey(EXTRA_HIDE_DEST)) hideDest = extras.getBoolean(EXTRA_HIDE_DEST, hideDest);
    }

    private String nonEmpty(@Nullable String s, String fallback) {
        return (s == null || s.trim().isEmpty()) ? fallback : s.trim();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && notificationManager != null) {
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "X MAPS Turn-by-Turn Navigation",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("Ongoing maneuver, distance, ETA and positioning mode during active navigation");
            ch.setShowBadge(false);
            ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            notificationManager.createNotificationChannel(ch);
        }
    }

    private String buildSignature() {
        return maneuver + "|" + maneuverDistance + "|" + remainingDistance + "|" + remainingTime + "|" + positioningMode + "|" + destination + "|" + muted + "|" + hideDest;
    }

    private void postNotification(boolean force) {
        String sig = buildSignature();
        long now = android.os.SystemClock.elapsedRealtime();
        if (!shouldPostNotification(sRunning, sig, lastSignature, now, lastNotifyAt, force) || notificationManager == null) {
            return;
        }
        lastNotifyAt = now;
        lastSignature = sig;
        notificationManager.notify(NOTIFICATION_ID, buildNotification());
    }

    private boolean allowLockscreenPrivateDetails() {
        if (hideDest) return false;
        try {
            int show = Settings.Secure.getInt(getContentResolver(), "lock_screen_show_notifications", 1);
            int allowPrivate = Settings.Secure.getInt(getContentResolver(), "lock_screen_allow_private_notifications", 1);
            return show == 1 && allowPrivate == 1;
        } catch (Exception ignored) {
            return !hideDest;
        }
    }

    private Notification buildNotification() {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.setAction(Intent.ACTION_MAIN);
        openIntent.addCategory(Intent.CATEGORY_LAUNCHER);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent openPi = PendingIntent.getActivity(
            this, 0, openIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent muteIntent = new Intent(this, XMapsNavigationService.class);
        muteIntent.setAction(ACTION_TOGGLE_MUTE);
        PendingIntent mutePi = PendingIntent.getService(
            this, 1, muteIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent endIntent = new Intent(this, XMapsNavigationService.class);
        endIntent.setAction(ACTION_END_NAV);
        PendingIntent endPi = PendingIntent.getService(
            this, 2, endIntent, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        String title = formatNotificationTitle(maneuverDistance, maneuver);
        String baseBody = formatNotificationBody(remainingDistance, remainingTime, positioningMode, destination, false);
        boolean showDest = allowLockscreenPrivateDetails() && !destination.isEmpty();
        String fullBody = formatNotificationBody(remainingDistance, remainingTime, positioningMode, destination, showDest);

        NotificationCompat.Builder publicBuilder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_nav)
            .setContentTitle(title)
            .setContentText(baseBody)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openPi);

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_nav)
            .setContentTitle(title)
            .setContentText(fullBody)
            .setSubText(showDest ? destination : positioningMode)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_NAVIGATION)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setContentIntent(openPi)
            .setVisibility(showDest ? NotificationCompat.VISIBILITY_PUBLIC : NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicBuilder.build())
            .addAction(0, "Open X MAPS", openPi)
            .addAction(0, muted ? "Unmute" : "Mute", mutePi)
            .addAction(0, "End Navigation", endPi);

        return builder.build();
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "xmaps:navigation");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(WAKELOCK_TIMEOUT_MS);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {
        }
    }

    private void stopForegroundNavigation() {
        sRunning = false;
        releaseWakeLock();
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override
    public void onDestroy() {
        sRunning = false;
        releaseWakeLock();
        super.onDestroy();
    }

    @Nullable
    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
