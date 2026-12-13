# Strata job broker

The one door to the local model. Strata (the local chat model) has a single slot, so every caller (Neon chats, the voice
agent, OpenCode runs, `local_worker` from other engines, scheduled jobs) goes through this broker instead of reaching the model
server directly. It keeps a durable queue in SQLite, runs one request at a time, and lets one caller reserve the model for a
whole agent run.

```
callers ──► broker :11402 ──► llama-swap :11400 ──► Strata
```

It speaks the OpenAI API (`/v1/chat/completions`, `/v1/models`, `/v1/embeddings`), so a caller only changes its base URL.

## What callers can ask for

| Header | Meaning |
|---|---|
| `X-Deep-Job: <title>` | Label shown in the queue and on the dashboard. |
| `X-Deep-Priority: high` | Jump the queue (the voice agent uses it). |
| `X-Deep-NoQueue: 1` | Do not wait: if the model is occupied, answer `429` with `error.type = "model_busy"` and an estimated wait. `local_worker` uses it so the calling engine does the task itself instead of queueing behind another run. |
| `X-Deep-Lease: <id>` | This request belongs to a held lease (below). |

## Lease: holding the model for one agent run

An agentic run (OpenCode working through tool calls and file reads) is many requests with gaps between them. Without a lease, a
second caller slips in between and the two interleave. A lease reserves Strata for the run:

- `POST /api/lease` with `{holder, job, ttl, wait_seconds, id?}`. `wait_seconds: 0` fails at once with `429 model_busy`; a
  larger value waits its turn. A caller may choose its own `id` (8-64 letters, digits, `-`, `_`) so it can put the id in a
  config file before the lease is granted.
- `POST /api/lease/{id}/renew` keeps it alive (default ttl 120 s, at most 900 s); a holder that goes quiet loses it.
- `DELETE /api/lease/{id}` releases it. `GET /api/lease` shows the holder and who is waiting.

Requests carrying the holder's `X-Deep-Lease` run first. Other callers wait, except that `X-Deep-Priority: high` requests still
run between the holder's requests so voice stays responsive. A broker restart drops leases; callers fall back to plain queueing.
The Neon side of this is `v1/src/engines/strata-lease.mjs`.

## Other routes

`/health`, `/api/queue` (and `/api/queue/{action}`), `/api/jobs/{id}` (and `/cancel`, `/position`), `POST /api/jobs`,
`/api/events` (server-sent events), and `/` (the dashboard: queue, current job with progress, lease holder). The optional GPU
sharing proxy is under `/api/gpu` and `/gpu/{image,music,whisper}/...`; it answers `503 not configured` until
`GPU_AGENT_URL` and friends are set.

Request and response bodies of jobs finished 3-10 days ago are purged hourly; the rows stay.

## Run it

```sh
cp .env.example .env          # then edit: at least BROKER_DATA_DIR if you do not want ./data
docker compose --env-file .env -p 27b-job-broker up -d --build
```

It listens on `127.0.0.1:11402` unless `BROKER_BIND` says otherwise. The queue database is `queue.sqlite3` in
`BROKER_DATA_DIR`; back it up before changing the schema or the code that touches it. Keep `.env` out of git: it holds the GPU
agent token.

## Tests

```sh
uv run --no-project --with pytest --with fastapi==0.115.6 --with httpx==0.28.1 --with 'uvicorn[standard]' \
  python -m pytest -q -p no:cacheprovider tests
```
