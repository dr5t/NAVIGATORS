package app.xmaps.nav;

import org.junit.Test;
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
}
