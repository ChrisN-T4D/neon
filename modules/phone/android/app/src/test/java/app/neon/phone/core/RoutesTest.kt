package app.neon.phone.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class RoutesTest {
    private val ts = "http://100.64.0.10:11410"
    private val lan = "http://192.168.1.20:11410"
    private val pub = "https://phone.example.com"

    @Test fun primaryFirstThenFallbacksInOrder() {
        assertEquals(listOf(ts, lan, pub), Routes.candidates(ts, listOf(lan, pub)))
    }

    @Test fun duplicatesAndRefusedUrlsAreDropped() {
        assertEquals(listOf(ts, pub), Routes.candidates("100.64.0.10:11410/", listOf(ts, "http://8.8.8.8:80", pub, pub)))
        assertEquals(listOf(lan), Routes.candidates(null, listOf(lan)))
        assertTrue(Routes.candidates(null, emptyList()).isEmpty())
    }

    @Test fun labelsSayWhichRoute() {
        assertEquals("Tailscale", Routes.label(ts))
        assertEquals("Tailscale", Routes.label("http://server.tail1234.ts.net:11410"))
        assertEquals("LAN", Routes.label(lan))
        assertEquals("Public", Routes.label(pub))
    }

    @Test fun planMovesOnAndBacksOffOnlyAfterAFullPass() {
        val p = RoutePlan(listOf(ts, lan, pub))
        assertEquals(ts, p.current())
        assertFalse(p.onFailed()); assertEquals(lan, p.current())
        assertFalse(p.onFailed()); assertEquals(pub, p.current())
        assertTrue(p.onFailed()); assertEquals(ts, p.current())   // whole pass failed: back off, start again at the first
    }

    @Test fun aSessionSendsThePlanBackToTheFirstRoute() {
        val p = RoutePlan(listOf(ts, lan, pub))
        p.onFailed(); p.onFailed()
        assertEquals(pub, p.current())
        p.onConnected()
        assertEquals(ts, p.current())
    }

    @Test fun aSingleRouteBacksOffEveryFailureLikeBefore() {
        val p = RoutePlan(listOf(ts))
        assertTrue(p.onFailed()); assertEquals(ts, p.current())
    }
}
