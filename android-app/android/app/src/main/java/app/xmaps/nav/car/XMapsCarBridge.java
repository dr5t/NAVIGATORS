package app.xmaps.nav.car;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

public final class XMapsCarBridge {

    public static final class QuickPlace {
        public final String name;
        public final String address;
        public final double lat;
        public final double lon;

        public QuickPlace(String name, String address, double lat, double lon) {
            this.name = name;
            this.address = address;
            this.lat = lat;
            this.lon = lon;
        }
    }

    public static final class NavState {
        public String uiMode = "explore";
        public String destinationName = "";
        public double destinationLat = Double.NaN;
        public double destinationLon = Double.NaN;
        public String instruction = "";
        public String nextInstruction = "";
        public String maneuverType = "turn";
        public String maneuverModifier = "";
        public int roundaboutExit = 0;
        public double stepDistanceMeters = 0d;
        public double remainingMeters = 0d;
        public long remainingSeconds = 0L;
        public String speedLimitLabel = "";
        public boolean muted = false;
        public List<QuickPlace> savedPlaces = Collections.emptyList();
    }

    public interface StateListener {
        void onStateUpdated(NavState state);
    }

    public interface CommandListener {
        void onCarCommand(String action, String label, double lat, double lon);
    }

    private static final XMapsCarBridge INSTANCE = new XMapsCarBridge();
    private NavState current = new NavState();
    private StateListener stateListener;
    private CommandListener commandListener;

    private XMapsCarBridge() {}

    public static XMapsCarBridge getInstance() {
        return INSTANCE;
    }

    public synchronized void setStateListener(StateListener listener) {
        this.stateListener = listener;
        if (listener != null) listener.onStateUpdated(copyState(current));
    }

    public synchronized void setCommandListener(CommandListener listener) {
        this.commandListener = listener;
    }

    public synchronized void updateState(NavState next) {
        if (next == null) return;
        this.current = copyState(next);
        if (stateListener != null) stateListener.onStateUpdated(copyState(current));
    }

    public synchronized NavState getState() {
        return copyState(current);
    }

    public synchronized void sendCommand(String action, String label, double lat, double lon) {
        if (commandListener != null) {
            commandListener.onCarCommand(action, label, lat, lon);
        }
    }

    private static NavState copyState(NavState s) {
        NavState c = new NavState();
        c.uiMode = s.uiMode != null ? s.uiMode : "explore";
        c.destinationName = s.destinationName != null ? s.destinationName : "";
        c.destinationLat = s.destinationLat;
        c.destinationLon = s.destinationLon;
        c.instruction = s.instruction != null ? s.instruction : "";
        c.nextInstruction = s.nextInstruction != null ? s.nextInstruction : "";
        c.maneuverType = s.maneuverType != null ? s.maneuverType : "turn";
        c.maneuverModifier = s.maneuverModifier != null ? s.maneuverModifier : "";
        c.roundaboutExit = s.roundaboutExit;
        c.stepDistanceMeters = s.stepDistanceMeters;
        c.remainingMeters = s.remainingMeters;
        c.remainingSeconds = s.remainingSeconds;
        c.speedLimitLabel = s.speedLimitLabel != null ? s.speedLimitLabel : "";
        c.muted = s.muted;
        c.savedPlaces = s.savedPlaces != null ? new ArrayList<>(s.savedPlaces) : Collections.emptyList();
        return c;
    }
}
