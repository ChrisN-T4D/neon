// Approval cards on the phone. Every approval card that is raised is pushed to the phone gateway (phone_approval) so the owner can decide from a
// notification; whenever the card is answered (any screen, the phone, or expiry) the phone is told to take the notification down (phone_approval_cancel).
// Best effort: a gateway or phone that is down is logged and never holds up the card, which stays answerable on every screen.
// Used as the session server's onPublish hook. `call(name, args)` reaches the phone gateway; the numbers are clamped to what the gateway accepts.
export function createPhoneApprovals({ call, asks, log = () => {}, now = Date.now }) {
  const fail = (what, id, e) => log(`phone approval ${what} for ${id} not sent: ${String(e?.message ?? e).slice(0, 160)}`);
  return (session, ev) => {
    if (ev.type === 'ask.question' && ev.data?.kind === 'approval') {
      const d = ev.data;
      const args = {
        askId: d.askId, question: String(d.question).slice(0, 400), details: (d.details ?? []).slice(0, 10).map((x) => String(x).slice(0, 500)),
        ...(d.reason ? { reason: String(d.reason).slice(0, 300) } : {}), mode: d.mode === 'quick' ? 'quick' : 'details',
        expires_ms: Math.max(1000, Math.min(3600000, (typeof d.expires === 'number' ? d.expires : now() + 600000) - now())), // time left, not a clock time: the phone's clock may differ
      };
      Promise.resolve().then(() => call('phone_approval', args)).catch((e) => fail('card', d.askId, e));
    } else if (ev.type === 'ask.answer' && asks.peek(ev.data?.askId)?.kind === 'approval') {
      const askId = ev.data.askId;
      Promise.resolve().then(() => call('phone_approval_cancel', { askId })).catch((e) => fail('cancel', askId, e));
      // An approval nobody answered is denied; cancelling its notification above makes it vanish as if it had been answered, so say plainly that it ran out (audit F24).
      if (ev.data.outcome === 'expired') {
        const what = String(asks.questionOf?.(askId) ?? '').slice(0, 200);
        Promise.resolve().then(() => call('phone_notify', { title: 'Neon: approval expired', text: `Nobody answered in time, so this was denied and nothing was done${what ? `: ${what}` : ''}. Ask Neon again if you still want it.`, channel: 'agent' })).catch((e) => fail('expiry notice', askId, e));
      }
    }
  };
}
