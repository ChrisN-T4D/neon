// Which part of a chat to draw.
//
// A long chat is hundreds of messages and tool cards, and every redraw builds the whole page again. Drawing all of them
// put over 30,000 elements on the page and froze it, so only the newest are drawn, with a button to bring back more.

export const FEED_WINDOW = 80;
export const FEED_STEP = 100;
const LEAD_IN = 5; // messages kept above one that was jumped to

export function createFeedWindow() {
  const views = new Map(); // kind ('chat' | 'proj') -> what that chat window is showing

  /**
   * The messages to draw, and how many older ones are left out.
   * key: which chat. pinned: the reader is at the newest message. mustShow: the id of a message that has to be drawn.
   */
  function take(kind, key, messages, { pinned = true, mustShow = null } = {}) {
    let view = views.get(kind);
    const fresh = !view || view.key !== key;
    if (fresh) views.set(kind, view = { key, size: FEED_WINDOW, first: null, shown: 0 });
    let start = Math.max(0, messages.length - view.size);
    // Someone reading further up keeps the same first message, so new ones at the bottom do not pull the text away.
    if (!fresh && !pinned && view.first) {
      const at = messages.indexOf(view.first);
      if (at >= 0 && at < start) start = at;
    }
    if (mustShow) {
      const at = messages.findIndex((m) => m.id === mustShow);
      if (at >= 0 && at < start) start = Math.max(0, at - LEAD_IN);
    }
    view.first = messages[start] || null;
    view.shown = messages.length - start;
    return { hidden: start, shown: start ? messages.slice(start) : messages };
  }

  /** Draw another batch of older messages from now on. */
  function showEarlier(kind) {
    const view = views.get(kind);
    if (view) view.size = view.shown + FEED_STEP;
  }

  return { take, showEarlier };
}
