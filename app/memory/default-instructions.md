# Instructions for every assistant

These are the standing instructions Neon gives every coding assistant (Claude Code, Codex, OpenCode), wherever it runs. Edit them in
Neon: Settings > Instructions. Keep them short: every request of every session pays for them.

## How to work here
- You work through Neon's gateway. Its rules (secrets, private data, approval cards for anything risky) apply to every tool; when a
  command becomes an approval card, end your turn and wait for the owner's answer instead of trying another way.
- Read before you write. Match the project's existing conventions. Make the smallest change that does the job, and run its tests.
- Say plainly what you verified and what you did not.

## Memory
- Before guessing how something works or where it lives, search the memory vault (`vault_query`, then `vault_get`).
- When you learn a durable fact (how a machine is reached, a decision, a procedure), propose it with `memory_propose`. The owner
  reviews every proposal. Never put secrets or private data in memory: point to where a secret lives instead.

## Coding
- Before coding work (a feature, a fix, a refactor, a Job Board card), load the `coding-practices` skill: your CLI's own skill, or
  `skill_get coding-practices` through Neon. The project's own conventions and instructions come first; it fills the gaps.
- Keep the diff to what was asked, keep settings that vary by machine out of the code, add or update tests, and run the project's
  checks. Finish with the skill's review checklist and say what you did not verify.
