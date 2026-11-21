package app.neon.phone.core

import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ConfirmNotifTest {
    private fun req(id: String = "c1") = ConfirmRequest(id, "phone.read_notifications", "claude", "read", "{}")

    @Test fun approveResolvesTrue() = runBlocking {
        val c = Confirmations()
        val r = async { c.ask(req(), 2_000) }
        while (c.pending.value.isEmpty()) delay(5)
        assertTrue(c.resolve("c1", true))
        assertTrue(r.await()); assertTrue(c.pending.value.isEmpty())
    }

    @Test fun declineAndTimeoutFailClosed() = runBlocking {
        val c = Confirmations()
        val r = async { c.ask(req("d"), 2_000) }
        while (c.pending.value.isEmpty()) delay(5)
        c.resolve("d", false); assertFalse(r.await())
        assertFalse(c.ask(req("t"), 50))                  // nobody answers
        assertFalse(c.resolve("t", true))                 // late tap on an expired request does nothing
        assertTrue(c.pending.value.isEmpty())
    }

    @Test fun duplicateIdIsRefused() = runBlocking {
        val c = Confirmations()
        val first = async { c.ask(req("x"), 1_000) }
        while (c.pending.value.isEmpty()) delay(5)
        assertFalse(c.ask(req("x"), 1_000))
        c.resolve("x", true); assertTrue(first.await())
    }

    private val recs = listOf(
        NotifRecord("com.example.news", "Headline", "Body", 300),
        NotifRecord("com.whatsapp", "Mel", "secret text", 200),
        NotifRecord("com.example.news", "Old", "Older", 100),
        NotifRecord("com.x8bit.bitwarden", "Vault", "code 123", 250),
    )

    @Test fun selectionOrderingLimitAndFilters() {
        assertEquals(listOf(300L, 250L), NotifPolicy.select(recs, 2, 0, null).map { it.ts })
        assertEquals(listOf(300L, 250L, 200L), NotifPolicy.select(recs, 20, 150, null).map { it.ts })
        assertEquals(listOf(300L, 100L), NotifPolicy.select(recs, 20, 0, setOf("com.example.news")).map { it.ts })
        assertEquals(1, NotifPolicy.select(recs, 0, 0, null).size) // limit clamps to >= 1
    }

    @Test fun sensitivePackagesAreRedacted() {
        val wa = NotifPolicy.toJson(recs[1]); assertTrue(wa.getBoolean("redacted")); assertFalse(wa.has("text")); assertFalse(wa.has("title"))
        val bw = NotifPolicy.toJson(recs[3]); assertTrue(bw.getBoolean("redacted")); assertFalse(bw.has("text"))
        val ok = NotifPolicy.toJson(recs[0]); assertEquals("Body", ok.getString("text")); assertFalse(ok.has("redacted"))
        assertEquals(500, NotifPolicy.toJson(NotifRecord("a.b", "t", "x".repeat(900), 1)).getString("text").length)
    }

    @Test fun queryReturnsArray() {
        val a = NotifPolicy.query(recs, JSONObject("""{"limit":2,"packages":["com.example.news"]}"""))
        assertEquals(2, a.length()); assertEquals(300L, a.getJSONObject(0).getLong("ts"))
    }

    @Test fun readNotificationArgsValidate() {
        fun v(j: String) = Tools.validate(Tools.READ_NOTIFICATIONS, JSONObject(j))
        assertNull(v("{}")); assertNull(v("""{"limit":5,"since_ts":123,"packages":["a.b"]}"""))
        assertNotNull(v("""{"limit":21}""")); assertNotNull(v("""{"limit":"5"}""")); assertNotNull(v("""{"since_ts":"x"}"""))
        assertNotNull(v("""{"packages":"a.b"}""")); assertNotNull(v("""{"packages":["bad name"]}""")); assertNotNull(v("""{"x":1}"""))
        assertEquals("confirm", Tools.effectiveTier(Tools.READ_NOTIFICATIONS, "auto"))
    }
}
