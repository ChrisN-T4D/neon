# Event contract v1

One envelope for everything on the shell's event stream (`events.schema.json`). Core types follow AG-UI's vocabulary: `run.*`, `message`, `message.delta`,
`thought.delta` (`{thoughtId?, text}`: a batched fragment of a thinking block as it streams; left out of the chat tail), `thought.summary` (the finished text), `tool.call|result|blocked`, `plan.set`, `ask.*`, `state.snapshot|delta`, `workspace.open`, `diagram.set`, `steer`, `notify.request`, `read.cursor`.
Workspace-specific events are `ws.<workspace>.<name>`. `dataClass` (`normal|student|private`; `private` = a turn run by a local-class engine, never shown to cloud agents or carried into their prompts) and `actor.class` (`cloud|local`) are mandatory so the policy wall never guesses.

`adapt.mjs` maps today's workbench events (`data/events.jsonl`) onto it. Run: `node --test contract/contract.test.mjs` (needs `ajv`, currently a transitive dependency).

| Legacy | Contract |
|---|---|
| tool_call, blocked | tool.call, tool.blocked |
| plan (`steps[{step,status}]`) | plan.set (`steps[{text,status}]`) |
| question | ask.question |
| thought_summary | thought.summary |
| human_message(_delivered), assistant_message | message (role user/assistant) |
| error, chat_ended, grade_started, grade_done | run.error, run.finished, run.started, run.finished |
| mode_changed | state.delta (`/mode`) |
| paused, resumed, human_action, pass_undone | steer (pause, resume, redirect/undo) |
| note_created, suggestion_created, reading, pass_done, human_saved, feedback_exported | ws.write.* |
| grade_stage, batch_*, refcheck_*, experts_done, import_done, upload_received, grade_overruled | ws.grade.* |

`session.segment` (action start|end, segmentId, previous, reason idle|workspace_switch|context_budget|manual, brief, gapSeconds) marks segment boundaries; events may carry a top-level `segment` id. See the sessions section of docs/ASSISTANT-PLAN.md.

`ask.question` data: `askId` (= the event id), `kind` (`question` | `approval`), `question`, optional `options`, `details[]`, `reason`. `ask.answer` data: `askId`, `text`, optional `choice`, `outcome` (`answered` | `done` | `denied` | `error`), `result`. For an approval the card text is written by the shell from validated arguments, never taken from the model.

Not yet in the workbench: `seq` (session service assigns), `message.delta`, `tool.result`, `state.snapshot`, `workspace.open`, `notify.request`, `read.cursor`.
