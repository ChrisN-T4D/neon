package app.neon.phone.core

import org.junit.Assert.*
import org.junit.Test

class TailscaleHintTest {
    @Test fun saysNothingWhenTailscaleWorked() { assertNull(TailscaleHint.message(false, true)); assertNull(TailscaleHint.message(false, false)) }
    @Test fun saysToTurnItOnWhenNoVpnIsUp() { assertEquals(TailscaleHint.OFF, TailscaleHint.message(true, false)) }
    @Test fun saysItIsBlockedWhenAVpnIsUpButTheRouteFailed() { assertEquals(TailscaleHint.ON_BUT_BLOCKED, TailscaleHint.message(true, true)) }
}
