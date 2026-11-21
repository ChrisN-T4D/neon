package app.neon.phone.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LinkHealthTest {
    @Test fun silentLinkIsStaleOnlyAfterTheWatchdog() {
        assertFalse(LinkPolicy.isStale(nowMs = 59_000, lastRxMs = 0))
        assertFalse(LinkPolicy.isStale(nowMs = LinkPolicy.WATCHDOG_MS, lastRxMs = 0))
        assertTrue(LinkPolicy.isStale(nowMs = LinkPolicy.WATCHDOG_MS + 1, lastRxMs = 0))
    }

    @Test fun watchdogOutlastsTheGatewayPingPeriodWithMargin() {
        // gateway pings every 25 s: two missed pings plus slack must pass before we declare the link dead
        assertTrue(LinkPolicy.WATCHDOG_MS > 2 * 25_000)
        assertTrue(LinkPolicy.WATCHDOG_CHECK_MS < LinkPolicy.WATCHDOG_MS)
    }

    @Test fun networkAppearingWhileOfflineKicksTheReconnect() {
        val t = NetTracker()
        assertEquals(NetAction.KICK, t.onAvailable(1))
    }

    @Test fun handoverToAnotherNetworkResetsALiveSocket() {
        val t = NetTracker()
        t.onAvailable(1)
        t.linkOpened()
        assertEquals(NetAction.NONE, t.onAvailable(1))      // same network re-announced
        assertEquals(NetAction.RESET, t.onAvailable(2))     // Wi-Fi -> mobile
        t.linkClosed()
        assertEquals(NetAction.KICK, t.onAvailable(2))
    }

    @Test fun losingTheLinkNetworkResetsButLosingAnOldOneDoesNot() {
        val t = NetTracker()
        t.onAvailable(1)
        t.linkOpened()
        assertEquals(NetAction.NONE, t.onLost(7))           // unrelated network
        assertEquals(NetAction.RESET, t.onLost(1))
        t.linkClosed()
        assertEquals(NetAction.NONE, t.onLost(1))           // already gone
    }

    @Test fun firstCallbackAfterOpenWithUnknownNetworkIsNotAReset() {
        val t = NetTracker()
        t.linkOpened()                                      // opened before the callback ever delivered
        assertEquals(NetAction.NONE, t.onAvailable(1))
    }
}
