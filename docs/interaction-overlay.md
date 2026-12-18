# Shared engine interaction and reply layout

Implemented on 2026-12-18. Push and host-native deployment approved by the owner.

Neon now renders markerless replies through the same overlay for all engines. Opening prose, plans/options, drafts/code, explicit requests for input, and activity use common components. Requests stay beside their original context, and caveats remain visible. Copy preserves the original reply. The completed stored blocks repair missed stream chunks and reproduce the same layout when reopened.

## Token cost

Layout runs in browser/server code using existing output. It adds no formatting instructions, response schema, summarization call, or model input tokens. Presentation rules were removed from the session prompt; substantive project, privacy, and permission instructions remain. Normal task instructions and native tool schemas still have their ordinary token costs. Existing native threads can retain the former formatting prompt until normal rollover; conversations are not reset.

The overlay does not invent a summary, options, questions, thinking, or tool activity. Plain prose remains prose. Only clear requests receive request styling; quoted questions, examples, code, and option descriptions are protected. The legacy detail marker remains readable. Phone and voice use the same deterministic opening-text selection, with a fixed chat notice when a reply starts with code or another unsuitable structure.

## Engine behavior

The shared interaction layer supplies stable run, text/thinking block, and tool-call identities. Tool results reconcile by identity even after intervening text. Nested OpenCode execute calls retain parent relationships; repeated snapshots do not duplicate actions. Failed, cancelled, and incomplete work are distinguished without assuming success.

Claude, Antigravity, and OpenCode retain dedicated adapters. Built-in Codex, Gemini, and Qwen configurations now use their native structured CLI transports. Native JSON event output is a CLI transport setting, not a model-generated response schema. Capabilities declare structured tools, thinking, attachments, resume, steering, and MCP support; the UI exposes limitations. Availability of native thinking or tools still depends on what the engine actually emits.

Existing built-in generic configurations upgrade automatically when their arguments match the old defaults. Custom argument templates retain the generic text adapter. Set an engine's `structuredOutput` to `false` to explicitly use that fallback. An unsupported native CLI protocol reports an actionable error rather than silently retrying a model request. Text-only adapters display text without fabricated activity.

Codex, Gemini, and Qwen structured adapters do not support mid-turn steering. They preserve native permission settings and apply Neon's existing native-tool/web restrictions. No permission-bypass flags were added.

Protocol references: [Codex configuration](https://developers.openai.com/codex/config-reference/), [Gemini headless output](https://geminicli.com/docs/cli/headless/), [Gemini configuration](https://geminicli.com/docs/reference/configuration/), [Qwen headless mode](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/), and [Qwen MCP](https://qwenlm.github.io/qwen-code-docs/en/users/features/mcp/).

## Validation and release

All 394 tests passed, including the real-browser check, with no skips. Tests cover native-protocol fixtures, adapter invocation and fallback, identity/replay handling, session storage and SSE mapping, markerless/legacy layout, conservative request extraction, raw copying, phone speech, cancellation, failures, and incomplete tools. Structured CLI tests use synthetic child processes; no paid/live model smoke tests were run. Gemini and Qwen were not installed on the implementation machine.

The optional real-browser test exercises the actual overlay and CSS with simulated transport, including dropped chunks, history parity, late tool results, steered user messages, copy fidelity, and a phone-size viewport. Run it by setting `NEON_TEST_CHROMIUM` to a Chromium executable when running `node --test test/overlay-browser.test.mjs` from `v1`. Set `NEON_TEST_SCREENSHOT` optionally to save the mobile screenshot. The normal suite skips this browser check when no executable is configured.

The current v1 installation runs directly under the user unit `neon1.service`; the owner explicitly approved restarting that service for this release. The repository's side-deploy tool targets the older container installation and does not package v1. For rollback, restore this change set while preserving unrelated working-tree edits, then restart the service; engine configurations may individually use `structuredOutput: false` for a text-only fallback. Stored legacy replies remain supported.
