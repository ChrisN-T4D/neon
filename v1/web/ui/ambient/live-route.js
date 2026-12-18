// Why a turn got the engine it got, in words, for the chat transcript.
//
// The server sends a notice only when the choice is worth saying out loud: Auto passed over an engine whose plan is used
// up, a plan is close to its limit, an engine picked by hand is already out, or a turn switched engines after a limit.
// Older servers put a code like "claude (auto_quota_headroom)" in the same field; that is not for people, so it is dropped.

const RAW_CODE_RE = /^[\w.-]+ \([a-z0-9_]+\)$/;

/** The sentence to show for a run start or a finished reply's route, or '' when nothing needs saying. */
export function routeLineText({ routeNotice = '', notice = '' } = {}) {
  const human = String(routeNotice || '').trim();
  if (human) return human;
  const legacy = String(notice || '').trim();
  return legacy && !RAW_CODE_RE.test(legacy) ? legacy : '';
}
