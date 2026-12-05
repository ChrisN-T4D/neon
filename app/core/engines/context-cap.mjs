// One context cap for every engine, cloud ones included: every model call re-reads the whole transcript, so a long thread spends plan quota fast.
// A chat segment closes (and carries on through a brief) once the last reply read this much, and each CLI that can compact itself in the middle
// of a run or a build is told to do it at about the same size.
export const CONTEXT_CAP = 125_000;
// Claude Code compacts about 33k tokens below the window it is given (20k kept for the summary, 13k buffer), so its window is the cap plus that.
export const CLAUDE_COMPACT_WINDOW = CONTEXT_CAP + 33_000;
