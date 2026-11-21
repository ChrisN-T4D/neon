package app.neon.phone.core

/**
 * The shell's approval cards on the phone (docs/PROTOCOL.md, "Approval cards on the phone"). Pure rules, no Android types, so they are unit tested.
 * The shell decides what a notification may do; the app follows its `mode` and never invents an answer: a quick card's notification has Approve and
 * Deny, a details card's has Open details and Deny, and Approve for a details card is only on the card the notification opens.
 */
enum class ApprovalMode { QUICK, DETAILS }

/** What the gateway sent. [expiresMs] is the time left when it was sent (not a clock time). */
data class ApprovalCard(val askId: String, val question: String, val details: List<String>, val reason: String?, val mode: ApprovalMode, val expiresMs: Long)

enum class ApprovalButton { APPROVE, DENY, OPEN }

/** What a tap on a notification button should do. */
sealed interface Tap {
    /** Send this answer (`Approve` or `Deny`) to the gateway. */
    data class Send(val choice: String) : Tap
    /** Show the card (details). */
    data object OpenCard : Tap
    /** The card ran out of time: do nothing but take the notification down. */
    data object Expired : Tap
    /** Approve on a locked phone: refused, the notification stays so it can be tapped again after unlocking. */
    data object NeedUnlock : Tap
}

object Approvals {
    const val APPROVE = "Approve"
    const val DENY = "Deny"
    const val VIA_NOTIFICATION = "notification"
    const val VIA_OVERLAY = "overlay"
    const val MIN_EXPIRY_MS = 1_000L
    const val MAX_EXPIRY_MS = 3_600_000L
    const val DEFAULT_EXPIRY_MS = 600_000L

    /** The same shape the shell and gateway use for a card id. */
    private val ID = Regex("^[A-Za-z0-9._:-]{1,120}$")
    fun validId(id: String?): Boolean = id != null && ID.matches(id)

    /** Only the exact word `quick` is quick; anything else (a mode a later shell invents, nothing at all) is the safer details card. */
    fun modeOf(s: String?): ApprovalMode = if (s == "quick") ApprovalMode.QUICK else ApprovalMode.DETAILS

    fun clampExpiry(ms: Long): Long = ms.coerceIn(MIN_EXPIRY_MS, MAX_EXPIRY_MS)

    /** The buttons a notification carries, in order. */
    fun buttons(mode: ApprovalMode): List<ApprovalButton> = when (mode) {
        ApprovalMode.QUICK -> listOf(ApprovalButton.APPROVE, ApprovalButton.DENY)
        ApprovalMode.DETAILS -> listOf(ApprovalButton.OPEN, ApprovalButton.DENY)
    }

    fun label(b: ApprovalButton) = when (b) { ApprovalButton.APPROVE -> "Approve"; ApprovalButton.DENY -> "Deny"; ApprovalButton.OPEN -> "Open details" }

    /**
     * A tap on a notification button. Deny always goes straight out. Approve goes out only for a quick card on an unlocked phone; a details
     * card never approves from a notification (its Approve button does not exist, and a stray Approve opens the card instead).
     */
    fun resolveTap(button: ApprovalButton, mode: ApprovalMode, locked: Boolean, expired: Boolean): Tap = when {
        expired -> Tap.Expired
        button == ApprovalButton.DENY -> Tap.Send(DENY)
        button == ApprovalButton.APPROVE && mode == ApprovalMode.QUICK -> if (locked) Tap.NeedUnlock else Tap.Send(APPROVE)
        else -> Tap.OpenCard
    }

    fun isExpired(nowMs: Long, expiresAtMs: Long): Boolean = nowMs >= expiresAtMs

    fun buttonOf(name: String?): ApprovalButton? = ApprovalButton.entries.firstOrNull { it.name == name }

    /** A stable notification id for a card (the same card always replaces its own notification). */
    fun notifId(askId: String): Int = 2_000 + (askId.hashCode() and 0xFFFFF)

    /** The notification's expanded text: the detail lines, then the reason. */
    fun bodyText(card: ApprovalCard): String =
        (card.details + listOfNotNull(card.reason?.let { "Why: $it" })).joinToString("\n")
}
