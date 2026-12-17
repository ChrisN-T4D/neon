# Tuning spike

Measures how reliably the local model (Strata) uses three tools as they are described today: memory `query`, `docs_read`,
and a control tool (`phone_battery`). It talks straight to the model endpoint with OpenAI-style tool calling, takes a
broker lease first, and answers every tool call from a fake backend over invented data. It changes nothing in Neon and
uses no cloud model.

- `node tune/selfcheck.mjs` proves the fixtures are solvable and the validator works (no model needed).
- `node tune/run.mjs --tools control --fixtures 1 --runs 1` is the one-call smoke test.
- `node tune/run.mjs` runs 10 fixtures per tool, 5 runs each, and writes `tune/results/<time>.jsonl` and `.summary.json`.

Scoring is code only: schema-valid calls, tool errors, the right facts in the final answer (substring match), calls,
tokens, time. `flaky fixtures` counts fixtures whose runs disagree: that variance is what the baseline is for. If the
control tool is not near 100%, suspect the setup before the model.

Limits: no engine sits between this runner and the model, so OpenCode's own prompt and tool handling are not measured;
the fake query backend is lenient (any shared word returns a note).
