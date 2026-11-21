package app.neon.phone.core

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ApprovalTest {
    private fun frame(vararg extra: Pair<String, Any?>): String {
        val o = JSONObject().put("v", 1).put("type", "approval").put("askId", "ask-1").put("question", "Add the to-do \"Email the dean\"").put("mode", "quick").put("expires_ms", 600000)
        extra.forEach { (k, v) -> if (v == null) o.remove(k) else o.put(k, v) }
        return o.toString()
    }
    private fun card(text: String): ApprovalCard = (Wire.parse(text) as Incoming.Approval).card

    // ---- parsing the frames

    @Test fun parsesAQuickCard() {
        val c = card(frame("details" to org.json.JSONArray(listOf("Due 2026-11-10")), "reason" to "You said to follow up"))
        assertEquals("ask-1", c.askId); assertEquals(ApprovalMode.QUICK, c.mode); assertEquals(600_000L, c.expiresMs)
        assertEquals(listOf("Due 2026-11-10"), c.details); assertEquals("You said to follow up", c.reason)
    }

    @Test fun anythingButQuickIsADetailsCard() {
        assertEquals(ApprovalMode.DETAILS, card(frame("mode" to "details")).mode)
        for (m in listOf("Quick", "QUICK", "instant", "", " quick")) assertEquals(m, ApprovalMode.DETAILS, card(frame("mode" to m)).mode)
        assertEquals("a missing mode", ApprovalMode.DETAILS, card(frame("mode" to null)).mode)
        assertEquals(ApprovalMode.DETAILS, card(frame("mode" to JSONObject.NULL)).mode)
        assertEquals(ApprovalMode.DETAILS, card(frame("mode" to 1)).mode)
    }

    @Test fun badCardsAreIgnoredNeverFatal() {
        for (f in listOf(frame("askId" to null), frame("askId" to ""), frame("askId" to "a b"), frame("askId" to "../x"), frame("askId" to 7), frame("askId" to "a".repeat(121)),
            frame("question" to null), frame("question" to ""), frame("question" to "   "), frame("question" to 5))) assertTrue(f, Wire.parse(f) is Incoming.Unknown)
    }

    @Test fun listsAndLengthsAreCappedAndTheTimeLeftIsClamped() {
        val many = org.json.JSONArray((1..15).map { "line $it" } + listOf("", " ", 3))
        val c = card(frame("details" to many, "reason" to "r".repeat(400), "question" to "q".repeat(500), "expires_ms" to 9_999_999_999L))
        assertEquals(10, c.details.size); assertEquals("line 1", c.details[0]); assertEquals(300, c.reason!!.length); assertEquals(400, c.question.length)
        assertEquals(Approvals.MAX_EXPIRY_MS, c.expiresMs)
        assertEquals(Approvals.MIN_EXPIRY_MS, card(frame("expires_ms" to 0)).expiresMs); assertEquals(Approvals.MIN_EXPIRY_MS, card(frame("expires_ms" to -5)).expiresMs)
        assertEquals(Approvals.DEFAULT_EXPIRY_MS, card(frame("expires_ms" to null)).expiresMs)
        assertEquals(500, card(frame("details" to org.json.JSONArray(listOf("x".repeat(900))))).details[0].length)
    }

    @Test fun parsesCancelAndDecisionResult() {
        assertEquals(Incoming.ApprovalCancel("ask-1"), Wire.parse("""{"v":1,"type":"approval_cancel","askId":"ask-1"}"""))
        assertTrue(Wire.parse("""{"v":1,"type":"approval_cancel"}""") is Incoming.Unknown)
        assertTrue(Wire.parse("""{"v":1,"type":"approval_cancel","askId":"bad id"}""") is Incoming.Unknown)
        assertEquals(Incoming.DecisionResult("ask-1", true, "done", null), Wire.parse("""{"v":1,"type":"decision_result","askId":"ask-1","ok":true,"outcome":"done"}"""))
        assertEquals(Incoming.DecisionResult("ask-1", false, null, "busy"), Wire.parse("""{"v":1,"type":"decision_result","askId":"ask-1","ok":false,"error":"busy"}"""))
        assertTrue(Wire.parse("""{"v":1,"type":"decision_result","ok":true}""") is Incoming.Unknown)
    }

    // ---- the decision frame we send

    @Test fun decisionFrameHasExactlyTheDocumentedFields() {
        val o = JSONObject(Wire.decision("ask-1", Approvals.APPROVE, Approvals.VIA_NOTIFICATION))
        assertEquals(setOf("v", "type", "askId", "choice", "via"), o.keys().asSequence().toSet())
        assertEquals(1, o.getInt("v")); assertEquals("decision", o.getString("type")); assertEquals("ask-1", o.getString("askId"))
        assertEquals("Approve", o.getString("choice")); assertEquals("notification", o.getString("via"))
        val d = JSONObject(Wire.decision("ask-2", Approvals.DENY, Approvals.VIA_OVERLAY)); assertEquals("Deny", d.getString("choice")); assertEquals("overlay", d.getString("via"))
    }

    // ---- what the buttons are and do

    @Test fun buttonsFollowTheMode() {
        assertEquals(listOf(ApprovalButton.APPROVE, ApprovalButton.DENY), Approvals.buttons(ApprovalMode.QUICK))
        assertEquals(listOf(ApprovalButton.OPEN, ApprovalButton.DENY), Approvals.buttons(ApprovalMode.DETAILS))
        assertFalse("a details notification never carries Approve", ApprovalButton.APPROVE in Approvals.buttons(ApprovalMode.DETAILS))
        assertEquals(listOf("Approve", "Deny"), Approvals.buttons(ApprovalMode.QUICK).map { Approvals.label(it) }); assertEquals("Open details", Approvals.label(ApprovalButton.OPEN))
    }

    @Test fun aQuickApproveGoesStraightOutOnAnUnlockedPhone() {
        assertEquals(Tap.Send("Approve"), Approvals.resolveTap(ApprovalButton.APPROVE, ApprovalMode.QUICK, locked = false, expired = false))
        assertEquals(Tap.Send("Deny"), Approvals.resolveTap(ApprovalButton.DENY, ApprovalMode.QUICK, locked = false, expired = false))
    }

    @Test fun approveNeedsAnUnlockedPhoneButDenyDoesNot() {
        assertEquals(Tap.NeedUnlock, Approvals.resolveTap(ApprovalButton.APPROVE, ApprovalMode.QUICK, locked = true, expired = false))
        assertEquals(Tap.Send("Deny"), Approvals.resolveTap(ApprovalButton.DENY, ApprovalMode.QUICK, locked = true, expired = false))
        assertEquals(Tap.Send("Deny"), Approvals.resolveTap(ApprovalButton.DENY, ApprovalMode.DETAILS, locked = true, expired = false))
    }

    @Test fun aDetailsCardNeverApprovesFromANotification() {
        for (locked in listOf(false, true)) {
            assertEquals(Tap.OpenCard, Approvals.resolveTap(ApprovalButton.OPEN, ApprovalMode.DETAILS, locked, expired = false))
            assertEquals("a stray Approve only opens the card", Tap.OpenCard, Approvals.resolveTap(ApprovalButton.APPROVE, ApprovalMode.DETAILS, locked, expired = false))
        }
        assertEquals(Tap.Send("Deny"), Approvals.resolveTap(ApprovalButton.DENY, ApprovalMode.DETAILS, locked = false, expired = false))
    }

    @Test fun anExpiredCardDoesNothingWhateverIsTapped() {
        for (b in ApprovalButton.entries) for (m in ApprovalMode.entries) for (locked in listOf(false, true)) assertEquals(Tap.Expired, Approvals.resolveTap(b, m, locked, expired = true))
    }

    @Test fun expiryIsAtTheMoment() {
        assertFalse(Approvals.isExpired(999, 1_000)); assertTrue(Approvals.isExpired(1_000, 1_000)); assertTrue(Approvals.isExpired(5_000, 1_000))
        assertTrue("an intent without an expiry never approves", Approvals.isExpired(System.currentTimeMillis(), 0L))
    }

    @Test fun idsModesAndButtonNames() {
        assertTrue(Approvals.validId("ask-mf3k9a-x9z1")); assertTrue(Approvals.validId("A.b_c:d-1")); assertTrue(Approvals.validId("a".repeat(120)))
        for (bad in listOf(null, "", "a b", "a\nb", "ask;rm", "a".repeat(121))) assertFalse(bad.toString(), Approvals.validId(bad))
        assertEquals(ApprovalButton.APPROVE, Approvals.buttonOf("APPROVE")); assertNull(Approvals.buttonOf("approve")); assertNull(Approvals.buttonOf(null)); assertNull(Approvals.buttonOf("OPEN_ALL"))
        assertEquals(ApprovalMode.QUICK, Approvals.modeOf("quick")); assertEquals(ApprovalMode.DETAILS, Approvals.modeOf(null)); assertEquals(ApprovalMode.DETAILS, Approvals.modeOf("anything"))
        assertEquals(Approvals.notifId("ask-1"), Approvals.notifId("ask-1")); assertNotEquals(Approvals.notifId("ask-1"), Approvals.notifId("ask-2"))
    }

    @Test fun notificationTextListsTheDetailsThenTheReason() {
        assertEquals("a\nb\nWhy: because", Approvals.bodyText(ApprovalCard("x", "q", listOf("a", "b"), "because", ApprovalMode.DETAILS, 1000)))
        assertEquals("", Approvals.bodyText(ApprovalCard("x", "q", emptyList(), null, ApprovalMode.QUICK, 1000)))
    }

    @Test fun otherFramesStillParse() {
        assertTrue(Wire.parse("""{"v":1,"type":"ready","t":5}""") is Incoming.Ready)
        assertTrue(Wire.parse("""{"v":1,"type":"approval-from-the-future"}""") is Incoming.Unknown)
    }
}
