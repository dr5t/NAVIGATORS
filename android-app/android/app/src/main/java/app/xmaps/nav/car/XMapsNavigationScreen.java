package app.xmaps.nav.car;

import android.os.Handler;
import android.os.Looper;

import androidx.annotation.NonNull;
import androidx.car.app.CarContext;
import androidx.car.app.Screen;
import androidx.car.app.model.Action;
import androidx.car.app.model.ActionStrip;
import androidx.car.app.model.CarLocation;
import androidx.car.app.model.DateTimeWithZone;
import androidx.car.app.model.Distance;
import androidx.car.app.model.ItemList;
import androidx.car.app.model.Metadata;
import androidx.car.app.model.Place;
import androidx.car.app.model.Row;
import androidx.car.app.model.Template;
import androidx.car.app.navigation.NavigationManager;
import androidx.car.app.navigation.NavigationManagerCallback;
import androidx.car.app.navigation.model.Maneuver;
import androidx.car.app.navigation.model.NavigationTemplate;
import androidx.car.app.navigation.model.PlaceListNavigationTemplate;
import androidx.car.app.navigation.model.RoutePreviewNavigationTemplate;
import androidx.car.app.navigation.model.RoutingInfo;
import androidx.car.app.navigation.model.Step;
import androidx.car.app.navigation.model.TravelEstimate;
import androidx.car.app.navigation.model.Trip;
import androidx.lifecycle.DefaultLifecycleObserver;
import androidx.lifecycle.LifecycleOwner;

import java.util.TimeZone;

public class XMapsNavigationScreen extends Screen implements XMapsCarBridge.StateListener, DefaultLifecycleObserver {

    private final NavigationManager navManager;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private boolean navSessionStarted = false;
    private XMapsCarBridge.NavState navState = new XMapsCarBridge.NavState();

    public XMapsNavigationScreen(@NonNull CarContext carContext) {
        super(carContext);
        this.navManager = carContext.getCarService(NavigationManager.class);
        getLifecycle().addObserver(this);
        this.navManager.setNavigationManagerCallback(new NavigationManagerCallback() {
            @Override
            public void onStopNavigation() {
                navSessionStarted = false;
                XMapsCarBridge.getInstance().sendCommand("stop_navigation", "", Double.NaN, Double.NaN);
            }
        });
    }

    @Override
    public void onStart(@NonNull LifecycleOwner owner) {
        XMapsCarBridge.getInstance().setStateListener(this);
    }

    @Override
    public void onStop(@NonNull LifecycleOwner owner) {
        XMapsCarBridge.getInstance().setStateListener(null);
    }

    @Override
    public void onStateUpdated(XMapsCarBridge.NavState state) {
        this.navState = state;
        mainHandler.post(() -> {
            syncNavigationManagerState();
            invalidate();
        });
    }

    private void syncNavigationManagerState() {
        if ("nav".equals(navState.uiMode)) {
            if (!navSessionStarted) {
                navSessionStarted = true;
                navManager.navigationStarted();
            }
            Step step = buildCurrentStep();
            TravelEstimate est = buildTravelEstimate(navState.remainingMeters, navState.remainingSeconds);
            Trip.Builder trip = new Trip.Builder()
                .addStep(step, buildStepEstimate(navState.stepDistanceMeters))
                .setCurrentRoad(navState.instruction != null ? navState.instruction : "");
            if (navState.destinationName != null && !navState.destinationName.isEmpty()) {
                trip.addDestination(
                    new androidx.car.app.navigation.model.Destination.Builder()
                        .setName(navState.destinationName)
                        .build(),
                    est
                );
            }
            navManager.updateTrip(trip.build());
        } else if (navSessionStarted) {
            navSessionStarted = false;
            navManager.navigationEnded();
        }
    }

    @NonNull
    @Override
    public Template onGetTemplate() {
        if ("nav".equals(navState.uiMode)) {
            return buildNavigationTemplate();
        }
        if ("route".equals(navState.uiMode) && navState.destinationName != null && !navState.destinationName.isEmpty()) {
            return buildRoutePreviewTemplate();
        }
        return buildPlaceListTemplate();
    }

    private Template buildNavigationTemplate() {
        Step step = buildCurrentStep();
        Distance stepDist = toCarDistance(navState.stepDistanceMeters);
        RoutingInfo.Builder routing = new RoutingInfo.Builder()
            .setCurrentStep(step, stepDist);
        if (navState.nextInstruction != null && !navState.nextInstruction.isEmpty()) {
            routing.setNextStep(new Step.Builder(navState.nextInstruction).build());
        }

        NavigationTemplate.Builder builder = new NavigationTemplate.Builder()
            .setNavigationInfo(routing.build())
            .setDestinationTravelEstimate(buildTravelEstimate(navState.remainingMeters, navState.remainingSeconds))
            .setActionStrip(new ActionStrip.Builder()
                .addAction(new Action.Builder()
                    .setTitle(navState.muted ? "Unmute" : "Mute")
                    .setOnClickListener(() -> XMapsCarBridge.getInstance().sendCommand("toggle_mute", "", Double.NaN, Double.NaN))
                    .build())
                .addAction(new Action.Builder()
                    .setTitle("Voice")
                    .setOnClickListener(() -> XMapsCarBridge.getInstance().sendCommand("voice_command", "", Double.NaN, Double.NaN))
                    .build())
                .addAction(new Action.Builder()
                    .setTitle("End")
                    .setOnClickListener(() -> XMapsCarBridge.getInstance().sendCommand("stop_navigation", "", Double.NaN, Double.NaN))
                    .build())
                .build());
        return builder.build();
    }

    private Template buildRoutePreviewTemplate() {
        String title = navState.destinationName != null && !navState.destinationName.isEmpty()
            ? navState.destinationName
            : "Selected Route";
        Row routeRow = new Row.Builder()
            .setTitle(title)
            .addText(formatDistanceLabel(navState.remainingMeters) + " · " + Math.max(1L, Math.round(navState.remainingSeconds / 60.0)) + " min")
            .build();
        ItemList itemList = new ItemList.Builder()
            .addItem(routeRow)
            .setOnSelectedListener(idx -> {})
            .build();

        return new RoutePreviewNavigationTemplate.Builder()
            .setTitle("X MAPS Route Preview")
            .setHeaderAction(Action.BACK)
            .setNavigateAction(new Action.Builder()
                .setTitle("Start")
                .setOnClickListener(() -> XMapsCarBridge.getInstance().sendCommand("start_navigation", title, navState.destinationLat, navState.destinationLon))
                .build())
            .setItemList(itemList)
            .build();
    }

    private Template buildPlaceListTemplate() {
        ItemList.Builder list = new ItemList.Builder();
        int count = 0;
        if (navState.savedPlaces != null) {
            for (XMapsCarBridge.QuickPlace qp : navState.savedPlaces) {
                if (count >= 6 || qp == null || qp.name == null) break;
                Row.Builder row = new Row.Builder()
                    .setTitle(qp.name)
                    .setBrowsable(false)
                    .setOnClickListener(() -> XMapsCarBridge.getInstance().sendCommand("select_destination", qp.name, qp.lat, qp.lon));
                if (qp.address != null && !qp.address.isEmpty()) {
                    row.addText(qp.address);
                }
                row.setMetadata(new Metadata.Builder()
                    .setPlace(new Place.Builder(CarLocation.create(qp.lat, qp.lon)).build())
                    .build());
                list.addItem(row.build());
                count++;
            }
        }
        if (count == 0) {
            list.setNoItemsMessage("Save places or start navigation on phone to view on vehicle display.");
        }
        return new PlaceListNavigationTemplate.Builder()
            .setTitle("X MAPS")
            .setHeaderAction(Action.APP_ICON)
            .setItemList(list.build())
            .setActionStrip(new ActionStrip.Builder()
                .addAction(new Action.Builder()
                    .setTitle("Voice")
                    .setOnClickListener(() -> XMapsCarBridge.getInstance().sendCommand("voice_command", "", Double.NaN, Double.NaN))
                    .build())
                .build())
            .build();
    }

    private Step buildCurrentStep() {
        String cue = navState.instruction != null && !navState.instruction.isEmpty()
            ? navState.instruction
            : "Follow route";
        Maneuver.Builder man = new Maneuver.Builder(mapManeuverType(navState.maneuverType, navState.maneuverModifier));
        if (navState.roundaboutExit > 0) {
            man.setRoundaboutExitNumber(navState.roundaboutExit);
        }
        return new Step.Builder(cue).setManeuver(man.build()).build();
    }

    private static int mapManeuverType(String typeRaw, String modRaw) {
        String t = typeRaw != null ? typeRaw.toLowerCase() : "";
        String m = modRaw != null ? modRaw.toLowerCase() : "";
        if ("depart".equals(t)) return Maneuver.TYPE_DEPART;
        if ("arrive".equals(t)) return Maneuver.TYPE_DESTINATION;
        if (t.contains("roundabout") || "rotary".equals(t)) {
            return m.contains("left") ? Maneuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CW : Maneuver.TYPE_ROUNDABOUT_ENTER_AND_EXIT_CCW;
        }
        if ("merge".equals(t)) return Maneuver.TYPE_MERGE_SIDE_UNSPECIFIED;
        if ("fork".equals(t)) return m.contains("left") ? Maneuver.TYPE_FORK_LEFT : Maneuver.TYPE_FORK_RIGHT;
        if ("off ramp".equals(t)) return m.contains("left") ? Maneuver.TYPE_OFF_RAMP_SLIGHT_LEFT : Maneuver.TYPE_OFF_RAMP_SLIGHT_RIGHT;
        if (m.contains("uturn") || m.contains("u-turn")) return Maneuver.TYPE_U_TURN_LEFT;
        if (m.contains("sharp left")) return Maneuver.TYPE_TURN_SHARP_LEFT;
        if (m.contains("slight left")) return Maneuver.TYPE_TURN_SLIGHT_LEFT;
        if (m.contains("left")) return Maneuver.TYPE_TURN_NORMAL_LEFT;
        if (m.contains("sharp right")) return Maneuver.TYPE_TURN_SHARP_RIGHT;
        if (m.contains("slight right")) return Maneuver.TYPE_TURN_SLIGHT_RIGHT;
        if (m.contains("right")) return Maneuver.TYPE_TURN_NORMAL_RIGHT;
        return Maneuver.TYPE_STRAIGHT;
    }

    private static Distance toCarDistance(double meters) {
        double safe = Math.max(0d, meters);
        if (safe >= 1000d) {
            return Distance.create(safe / 1000d, Distance.UNIT_KILOMETERS_P1);
        }
        return Distance.create(Math.round(safe), Distance.UNIT_METERS);
    }

    private static TravelEstimate buildStepEstimate(double meters) {
        long sec = Math.max(1L, Math.round(meters / 10d));
        long arrival = System.currentTimeMillis() + sec * 1000L;
        return new TravelEstimate.Builder(
            toCarDistance(meters),
            DateTimeWithZone.create(arrival, TimeZone.getDefault())
        ).setRemainingTimeSeconds(sec).build();
    }

    private static TravelEstimate buildTravelEstimate(double meters, long sec) {
        long safeSec = Math.max(0L, sec);
        long arrival = System.currentTimeMillis() + safeSec * 1000L;
        return new TravelEstimate.Builder(
            toCarDistance(meters),
            DateTimeWithZone.create(arrival, TimeZone.getDefault())
        ).setRemainingTimeSeconds(safeSec).build();
    }

    private static String formatDistanceLabel(double meters) {
        if (meters >= 1000d) return String.format(java.util.Locale.US, "%.1f km", meters / 1000d);
        return Math.round(Math.max(0d, meters)) + " m";
    }
}
