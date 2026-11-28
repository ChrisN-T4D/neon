package app.neon.phone.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class PairPlanTest {
    private val ts = "http://100.100.0.1:11410"
    private val lan = "http://192.168.1.20:11410"

    @Test fun neonsAddressesAreTriedInOrder() {
        assertEquals(listOf(ts, lan), PairPlan.candidates(listOf(ts, lan)))
        assertEquals(listOf(ts), PairPlan.candidates(listOf("100.100.0.1:11410", ts)))
    }

    @Test fun httpsOnAHomeOrTailscaleAddressAlsoTriesHttp() {
        assertEquals(listOf("https://100.100.0.1:11410", ts), PairPlan.candidates(listOf("https://100.100.0.1:11410")))
        assertEquals(listOf("https://192.168.1.20:11410", lan), PairPlan.candidates(listOf("https://192.168.1.20:11410/")))
        // a public https address is left alone, and plain http to the internet is refused outright
        assertEquals(listOf("https://phone.example.com"), PairPlan.candidates(listOf("https://phone.example.com")))
        assertTrue(PairPlan.candidates(listOf("http://8.8.8.8:11410", "", "not a url")).isEmpty())
    }

    @Test fun everyOtherRouteIsKeptAsABackup() {
        // paired over the LAN because Tailscale was off: Tailscale stays as a backup for away from home
        assertEquals(listOf(ts), PairPlan.fallbacks(lan, listOf(ts, lan), listOf(lan)))
        assertEquals(listOf(lan), PairPlan.fallbacks(ts, listOf(ts), listOf(lan)))
        // a mistyped https address that failed is still harmless as a backup, but the twin that worked is not repeated
        assertEquals(listOf("https://100.100.0.1:11410", lan), PairPlan.fallbacks(ts, listOf("https://100.100.0.1:11410"), listOf(lan)))
    }

    @Test fun unreachableSaysWhatToDo() {
        val both = PairPlan.unreachable(listOf(ts, lan))
        assertTrue(both, "turn on Tailscale or join your home Wi-Fi" in both)
        assertTrue(both, ts in both && lan in both)
        assertTrue("turn on Tailscale" in PairPlan.unreachable(listOf(ts)))
        assertTrue("Check the address" in PairPlan.unreachable(listOf("https://phone.example.com")))
    }
}
