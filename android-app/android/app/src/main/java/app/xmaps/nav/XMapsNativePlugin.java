package app.xmaps.nav;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.provider.Settings;

import androidx.annotation.NonNull;
import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.File;

@CapacitorPlugin(
    name = "XMapsNative",
    permissions = {
        @Permission(
            strings = {
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            },
            alias = "location"
        )
    }
)
public class XMapsNativePlugin extends Plugin implements SensorEventListener {

    private SensorManager sensorManager;
    private LocationManager locationManager;
    private ConnectivityManager connectivityManager;
    private ConnectivityManager.NetworkCallback networkCallback;

    private Sensor accelSensor;
    private Sensor gyroSensor;
    private Sensor rotSensor;

    private final float[] lastAccel = new float[]{0f, 0f, 9.81f};
    private final float[] lastGyro = new float[]{0f, 0f, 0f};
    private final float[] rotMatrix = new float[9];
    private final float[] orientation = new float[3];
    private float lastHeadingRad = Float.NaN;
    private boolean hasAccelSample = false;
    private boolean hasGyroSample = false;
    private boolean sensorsActive = false;

    private Handler emitterHandler;
    private Runnable imuEmitRunnable;
    private LocationListener locationListener;

    @Override
    public void load() {
        Context ctx = getContext();
        sensorManager = (SensorManager) ctx.getSystemService(Context.SENSOR_SERVICE);
        locationManager = (LocationManager) ctx.getSystemService(Context.LOCATION_SERVICE);
        connectivityManager = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        if (sensorManager != null) {
            accelSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            gyroSensor = sensorManager.getDefaultSensor(Sensor.TYPE_GYROSCOPE);
            rotSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ROTATION_VECTOR);
        }
        emitterHandler = new Handler(Looper.getMainLooper());
        registerNetworkMonitor();
    }

    private void registerNetworkMonitor() {
        if (connectivityManager == null || networkCallback != null) return;
        networkCallback = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onAvailable(@NonNull Network network) {
                emitNetworkState(true);
            }

            @Override
            public void onLost(@NonNull Network network) {
                emitNetworkState(isOnlineNow());
            }

            @Override
            public void onCapabilitiesChanged(@NonNull Network network, @NonNull NetworkCapabilities caps) {
                boolean valid = caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
                emitNetworkState(valid);
            }
        };
        try {
            NetworkRequest req = new NetworkRequest.Builder()
                .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                .build();
            connectivityManager.registerNetworkCallback(req, networkCallback);
        } catch (Exception ignored) {
        }
    }

    private void emitNetworkState(boolean online) {
        JSObject data = new JSObject();
        data.put("online", online);
        notifyListeners("networkChange", data, true);
    }

    private boolean isOnlineNow() {
        if (connectivityManager == null) return false;
        Network active = connectivityManager.getActiveNetwork();
        if (active == null) return false;
        NetworkCapabilities caps = connectivityManager.getNetworkCapabilities(active);
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    private JSObject buildPermissionPayload() {
        Context ctx = getContext();
        boolean fine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean gpsEnabled = false;
        boolean netEnabled = false;
        if (locationManager != null) {
            try {
                gpsEnabled = locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER);
                netEnabled = locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
            } catch (Exception ignored) {
            }
        }
        String status = fine ? "precise" : (coarse ? "approximate" : "denied");
        JSObject ret = new JSObject();
        ret.put("status", status);
        ret.put("fineGranted", fine);
        ret.put("coarseGranted", coarse);
        ret.put("gpsEnabled", gpsEnabled);
        ret.put("networkEnabled", netEnabled);
        return ret;
    }

    @PluginMethod
    public void checkLocationPermission(PluginCall call) {
        call.resolve(buildPermissionPayload());
    }

    @PluginMethod
    public void requestLocationPermission(PluginCall call) {
        if (getPermissionState("location") == PermissionState.GRANTED) {
            call.resolve(buildPermissionPayload());
            return;
        }
        requestPermissionForAlias("location", call, "locationPermissionCallback");
    }

    @PermissionCallback
    private void locationPermissionCallback(PluginCall call) {
        call.resolve(buildPermissionPayload());
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.fromParts("package", getContext().getPackageName(), null));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception e) {
            call.reject("Unable to open settings", e);
        }
    }

    @PluginMethod
    public void getCapabilities(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("hasAccelerometer", accelSensor != null);
        ret.put("hasGyroscope", gyroSensor != null);
        ret.put("hasRotationVector", rotSensor != null);
        ret.put("online", isOnlineNow());
        ret.put("permission", buildPermissionPayload());
        ret.put("storage", readStorageStats());
        call.resolve(ret);
    }

    private JSObject readStorageStats() {
        File filesDir = getContext().getFilesDir();
        long freeBytes = 0L;
        long totalBytes = 0L;
        try {
            StatFs stat = new StatFs(filesDir.getAbsolutePath());
            freeBytes = stat.getAvailableBytes();
            totalBytes = stat.getTotalBytes();
        } catch (Exception ignored) {
        }
        JSObject out = new JSObject();
        out.put("freeBytes", freeBytes);
        out.put("totalBytes", totalBytes);
        out.put("appDataBytes", dirSize(filesDir));
        return out;
    }

    private long dirSize(File dir) {
        if (dir == null || !dir.exists()) return 0L;
        long size = 0L;
        File[] children = dir.listFiles();
        if (children == null) return 0L;
        for (File child : children) {
            if (child.isDirectory()) {
                size += dirSize(child);
            } else {
                size += child.length();
            }
        }
        return size;
    }

    @PluginMethod
    public void getStorageStats(PluginCall call) {
        call.resolve(readStorageStats());
    }

    @PluginMethod
    public void startSensors(PluginCall call) {
        if (sensorsActive) {
            call.resolve();
            return;
        }
        sensorsActive = true;
        hasAccelSample = false;
        hasGyroSample = false;

        if (sensorManager != null) {
            if (accelSensor != null) {
                sensorManager.registerListener(this, accelSensor, SensorManager.SENSOR_DELAY_GAME);
            }
            if (gyroSensor != null) {
                sensorManager.registerListener(this, gyroSensor, SensorManager.SENSOR_DELAY_GAME);
            }
            if (rotSensor != null) {
                sensorManager.registerListener(this, rotSensor, SensorManager.SENSOR_DELAY_GAME);
            }
        }

        if (imuEmitRunnable == null) {
            imuEmitRunnable = new Runnable() {
                @Override
                public void run() {
                    if (!sensorsActive) return;
                    if (hasAccelSample || hasGyroSample) {
                        JSObject data = new JSObject();
                        data.put("ax", lastAccel[0]);
                        data.put("ay", lastAccel[1]);
                        data.put("az", lastAccel[2]);
                        data.put("gx", lastGyro[0]);
                        data.put("gy", lastGyro[1]);
                        data.put("gz", lastGyro[2]);
                        data.put("hasAccel", hasAccelSample);
                        data.put("hasGyro", hasGyroSample);
                        if (!Float.isNaN(lastHeadingRad)) {
                            data.put("headingRad", lastHeadingRad);
                        }
                        data.put("timestamp", System.currentTimeMillis());
                        notifyListeners("imuSample", data, false);
                    }
                    emitterHandler.postDelayed(this, 100L);
                }
            };
        }
        emitterHandler.removeCallbacks(imuEmitRunnable);
        emitterHandler.post(imuEmitRunnable);

        startLocationUpdates();
        call.resolve();
    }

    private void startLocationUpdates() {
        if (locationManager == null) return;
        Context ctx = getContext();
        boolean fine = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        boolean coarse = ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION)
            == PackageManager.PERMISSION_GRANTED;
        if (!fine && !coarse) return;

        if (locationListener == null) {
            locationListener = new LocationListener() {
                @Override
                public void onLocationChanged(@NonNull Location loc) {
                    emitLocation(loc);
                }

                @Override
                public void onStatusChanged(String provider, int status, Bundle extras) {
                }

                @Override
                public void onProviderEnabled(@NonNull String provider) {
                }

                @Override
                public void onProviderDisabled(@NonNull String provider) {
                }
            };
        }

        emitterHandler.post(() -> {
            try {
                if (fine && locationManager.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
                    locationManager.requestLocationUpdates(LocationManager.GPS_PROVIDER, 1000L, 0f, locationListener, Looper.getMainLooper());
                    Location lastGps = locationManager.getLastKnownLocation(LocationManager.GPS_PROVIDER);
                    if (lastGps != null && (System.currentTimeMillis() - lastGps.getTime()) < 15000L) {
                        emitLocation(lastGps);
                    }
                }
                if (locationManager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                    locationManager.requestLocationUpdates(LocationManager.NETWORK_PROVIDER, 2500L, 5f, locationListener, Looper.getMainLooper());
                    Location lastNet = locationManager.getLastKnownLocation(LocationManager.NETWORK_PROVIDER);
                    if (lastNet != null && (System.currentTimeMillis() - lastNet.getTime()) < 20000L) {
                        emitLocation(lastNet);
                    }
                }
            } catch (SecurityException ignored) {
            }
        });
    }

    private void emitLocation(Location loc) {
        JSObject data = new JSObject();
        data.put("lat", loc.getLatitude());
        data.put("lon", loc.getLongitude());
        data.put("accuracy", loc.hasAccuracy() ? loc.getAccuracy() : 50.0f);
        data.put("speed", loc.hasSpeed() ? loc.getSpeed() : 0.0f);
        data.put("speedKnown", loc.hasSpeed());
        data.put("bearing", loc.hasBearing() ? loc.getBearing() : 0.0f);
        data.put("bearingKnown", loc.hasBearing());
        data.put("provider", loc.getProvider() != null ? loc.getProvider() : "unknown");
        data.put("timestamp", loc.getTime());
        notifyListeners("gnssFix", data, false);
    }

    @PluginMethod
    public void stopSensors(PluginCall call) {
        stopInternal();
        call.resolve();
    }

    private void stopInternal() {
        sensorsActive = false;
        if (emitterHandler != null && imuEmitRunnable != null) {
            emitterHandler.removeCallbacks(imuEmitRunnable);
        }
        if (sensorManager != null) {
            sensorManager.unregisterListener(this);
        }
        if (locationManager != null && locationListener != null) {
            try {
                locationManager.removeUpdates(locationListener);
            } catch (SecurityException ignored) {
            }
        }
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (!sensorsActive || event == null || event.sensor == null) return;
        int type = event.sensor.getType();
        if (type == Sensor.TYPE_ACCELEROMETER) {
            lastAccel[0] = event.values[0];
            lastAccel[1] = event.values[1];
            lastAccel[2] = event.values[2];
            hasAccelSample = true;
        } else if (type == Sensor.TYPE_GYROSCOPE) {
            lastGyro[0] = event.values[0];
            lastGyro[1] = event.values[1];
            lastGyro[2] = event.values[2];
            hasGyroSample = true;
        } else if (type == Sensor.TYPE_ROTATION_VECTOR) {
            SensorManager.getRotationMatrixFromVector(rotMatrix, event.values);
            SensorManager.getOrientation(rotMatrix, orientation);
            float azimuth = orientation[0];
            if (azimuth < 0) azimuth += (float) (2.0 * Math.PI);
            lastHeadingRad = azimuth;
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {
    }

    @Override
    protected void handleOnPause() {
        if (sensorsActive && sensorManager != null) {
            sensorManager.unregisterListener(this);
            if (emitterHandler != null && imuEmitRunnable != null) {
                emitterHandler.removeCallbacks(imuEmitRunnable);
            }
            if (locationManager != null && locationListener != null) {
                try {
                    locationManager.removeUpdates(locationListener);
                } catch (SecurityException ignored) {
                }
            }
        }
    }

    @Override
    protected void handleOnResume() {
        if (sensorsActive) {
            if (sensorManager != null) {
                if (accelSensor != null) sensorManager.registerListener(this, accelSensor, SensorManager.SENSOR_DELAY_GAME);
                if (gyroSensor != null) sensorManager.registerListener(this, gyroSensor, SensorManager.SENSOR_DELAY_GAME);
                if (rotSensor != null) sensorManager.registerListener(this, rotSensor, SensorManager.SENSOR_DELAY_GAME);
            }
            if (emitterHandler != null && imuEmitRunnable != null) {
                emitterHandler.removeCallbacks(imuEmitRunnable);
                emitterHandler.post(imuEmitRunnable);
            }
            startLocationUpdates();
        }
    }

    @Override
    protected void handleOnDestroy() {
        stopInternal();
        if (connectivityManager != null && networkCallback != null) {
            try {
                connectivityManager.unregisterNetworkCallback(networkCallback);
            } catch (Exception ignored) {
            }
            networkCallback = null;
        }
    }
}
