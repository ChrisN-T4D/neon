# Decision model (on a machine with a GPU)

A small **decision model** reads each main-chat message, with the exchange just before it, and gives the probability that it is
work: something to build, change or fix, or to think through first. In **Suggest** mode (Settings > Intake), past a threshold the
chat engine gets a private note and may ask whether to start a job, quick fix or brainstorm. Only the user's tap on the
`hand_off` card starts one. What the user then starts becomes a labelled example, so the threshold, and later the model, improve.

It is a "System One" model: it returns calibrated probabilities instead of text, in the format of TypeSafe's Jev, served by
llama.cpp's `/v1/systemone` (build b12375 or later). It runs on your own network, so it may read any message, student data included.

**Why this model.** On 62 of the owner's real messages, labelled by hand (2026-11-29), the chat model Strata agreed only 39-50% of the
time and said 0.9 confidence on every answer. With the context, P(work) >= 0.5, **Kev-4B** (Apache 2.0, ggml-org/Kev-4B-GGUF, Q8_0)
flagged 34 messages, 27 of them rightly, and caught 27 of the 39 work messages, at about 1 s each on an RTX 3060. Kev-9B, lev 4B,
Kev-0.8B and Laya did worse, and Julia-1 didn't load in b12375. The 4-bit Kev-4B caught 2 fewer.

## Install (once, on the GPU machine, as your user)
1. `./install.sh --host <that machine's LAN address>`. Options: `--backend vulkan|cuda|cpu` (vulkan is the default and also suits
   NVIDIA drivers too old for the CUDA 12.8 build; the GPU machine's 535 driver is one), `--port 8160`, `--dir ~/decision-model`,
   `--dry-run`, `--print-unit`.
   It downloads llama.cpp b12375 and Kev-4B, both pinned and checked against SHA-256. It writes the user service
   `decision-model.service`, starts it, and checks it answers. If lingering is off, it tells you the one sudo command
   (`loginctl enable-linger $USER`) that keeps the service up without a login.
2. In Neon: switch on the **Decision model** add-on (Settings > Add-ons, or `./neon addons`), and add to `config/modules.json`
   in the Neon folder on the host (`side-config/modules.json` for a side install):
   `"decision": { "url": "http://<address>:8160", "model": "Kev-4B" }`, then `./neon restart`. Settings > Add-ons tests it.
   Edit the host's file, not the one inside the container: the container's copy is replaced from the host's at every start.
3. Settings > Intake: pick **Suggest**.

`NEON_DECIDER_URL` (and `NEON_DECIDER_MODEL`) in Neon's environment override the module's settings.

## Sharing the GPU
The service holds about 5 GB of a 12 GB card. If heavy jobs (image or music generation) need the whole card, have whatever starts
them call `decision_pause` before and `decision_resume` after; `coordinator-hook.sh` has both, plus `decision_ensure` for after a
reboot. On the GPU machine, `~/.local/bin/gpu-workload-coordinator` does this inline. While it is stopped, Neon gives no suggestions; the chat
works as usual.

## Trying another model
`./try-model.sh --host <address> -hf ggml-org/Kev-9B-GGUF:Q4_K_M` stops the service and serves that model on the same port. Run
Settings > Intake's check against your labels, then `./try-model.sh --stop` and `systemctl --user start decision-model.service`.
To switch models for good, change `MODEL_*` in `install.sh` (with the file's SHA-256 from the Hugging Face API) and run it again.

## What Neon sends it
`POST /v1/systemone` with `state`: "The user's newest message: … Just before, for context only: The user: … Neon: …", and two
questions: `route` (choice: chat, brainstorm, fix, job) and `work` (yes/no). Neon uses P(work) = 1 - P(chat) and logs the yes/no
answer beside it (`app/core/pipeline/decider-s1.mjs`).
