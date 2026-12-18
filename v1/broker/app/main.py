from __future__ import annotations

import asyncio
import json
import os
import re
import sqlite3
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse

ROOT = Path(__file__).resolve().parent.parent
DB_PATH = Path(os.getenv("BROKER_DB", ROOT / "data" / "queue.sqlite3"))
UPSTREAM = os.getenv("BROKER_UPSTREAM", "http://127.0.0.1:11400").rstrip("/")
GPU_AGENT = os.getenv("GPU_AGENT_URL", "").rstrip("/")
GPU_AGENT_TOKEN = os.getenv("GPU_AGENT_TOKEN", "")
GPU_IMAGE_UPSTREAM = os.getenv("GPU_IMAGE_UPSTREAM", "").rstrip("/")
GPU_MUSIC_UPSTREAM = os.getenv("GPU_MUSIC_UPSTREAM", "").rstrip("/")
GPU_WHISPER_UPSTREAM = os.getenv("GPU_WHISPER_UPSTREAM", "").rstrip("/")
MAX_JOB_SECONDS = float(os.getenv("BROKER_MAX_JOB_SECONDS", "900"))
CONNECT_TIMEOUT = float(os.getenv("BROKER_CONNECT_TIMEOUT", "10"))
READ_TIMEOUT = float(os.getenv("BROKER_READ_TIMEOUT", "180"))
MAX_QUEUE_SECONDS = float(os.getenv("BROKER_MAX_QUEUE_SECONDS", "1800"))
PRIORITY_NAMES = {"low": -1, "normal": 0, "high": 1}
events: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
stream_clients: dict[str, asyncio.Queue[bytes | None]] = {}
cancel_events: dict[str, asyncio.Event] = {}
progress: dict[str, dict[str, Any]] = {}
# Streams whose final chunk (finish_reason) was already sent: a later client disconnect is just the client hanging up early.
finished_streams: set[str] = set()
worker_tasks: list[asyncio.Task] = []
# Strata is the only local chat model and has ONE slot. Every chat model name (deep, strata, voice and the
# other aliases) is the same model, so they all share one lane with one worker: strictly one request at a time.
LANES = {"27b": 1}
# Aliases that used to be a separate small model. Still asked for non-thinking answers by default.
VOICE_MODELS = {"voice", "qwen3.5-4b", "qwen3.5-4b-uncensored", "lab-voice", "magmell-rp"}
LANE = "27b"
# Lease: one caller (an agentic OpenCode run) keeps the model across several requests. Jobs at or above this
# priority (voice, dream diary) still run between the holder's requests so interactive callers are not starved.
INTERACTIVE_PRIORITY = 1
LEASE_DEFAULT_TTL = float(os.getenv("BROKER_LEASE_TTL", "120"))
LEASE_MAX_TTL = 900.0
# Request and answer bodies are only needed while a job is live or being collected.
BODY_KEEP_SECONDS = float(os.getenv("BROKER_BODY_KEEP_SECONDS", str(3 * 86400)))
# In memory on purpose: a broker restart drops leases, which falls back to plain one-at-a-time queueing.
lease: dict[str, Any] | None = None
# Wakes the idle worker the moment there is something to do, instead of after its half-second poll.
wake: asyncio.Event | None = None
wake_loop: asyncio.AbstractEventLoop | None = None


def poke() -> None:
    if wake is not None and wake_loop is not None:
        wake_loop.call_soon_threadsafe(wake.set)
lease_waiters: list[dict[str, Any]] = []
recent_seconds: deque[int] = deque(maxlen=20)


def lane_for(model: str) -> str:
    return LANE

app = FastAPI(title="27B Job Broker", version="0.5.0")
gpu_switch_lock = asyncio.Lock()
gpu_last_error: str | None = None
gpu_last_request: dict[str, Any] | None = None


def now() -> str:
    return datetime.now(timezone.utc).isoformat()


def connect() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    c = sqlite3.connect(DB_PATH, timeout=30)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA journal_mode=WAL")
    c.execute(
        """CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY, request_id TEXT NOT NULL UNIQUE, title TEXT NOT NULL,
        status TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0, position INTEGER NOT NULL,
        session_key TEXT, model TEXT NOT NULL, submitted_at TEXT NOT NULL, started_at TEXT,
        finished_at TEXT, estimated_seconds INTEGER, actual_seconds INTEGER, error TEXT,
        request_json TEXT NOT NULL, response_json TEXT)"""
    )
    columns = {r["name"] for r in c.execute("PRAGMA table_info(jobs)")}
    if "lane" not in columns:
        c.execute("ALTER TABLE jobs ADD COLUMN lane TEXT NOT NULL DEFAULT '27b'")
        c.execute("UPDATE jobs SET lane='4b' WHERE lower(model) IN ('voice','qwen3.5-4b','qwen3.5-4b-uncensored','lab-voice','magmell-rp')")
    if "lease_id" not in columns:
        c.execute("ALTER TABLE jobs ADD COLUMN lease_id TEXT")
    # The worker polls for queued/running rows every half second; without this each poll scans the whole history.
    c.execute("CREATE INDEX IF NOT EXISTS idx_jobs_status_lane ON jobs(status, lane)")
    c.execute("CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)")
    c.commit()
    return c


def rj(row: sqlite3.Row) -> dict[str, Any]:
    return dict(row)


def emit_sync(kind: str, job: sqlite3.Row | None = None) -> None:
    try:
        events.put_nowait({"type": kind, "job": rj(job) if job else None, "at": now()})
    except asyncio.QueueFull:
        pass


async def emit(kind: str, job: sqlite3.Row | None = None) -> None:
    emit_sync(kind, job)


def paused(c: sqlite3.Connection) -> bool:
    r = c.execute("SELECT value FROM settings WHERE key='paused'").fetchone()
    return bool(r and r["value"] == "1")


def lease_view(held: dict[str, Any] | None) -> dict[str, Any] | None:
    if not held:
        return None
    return {"id": held["id"], "holder": held["holder"], "job": held["job"], "ttl": held["ttl"],
            "held_seconds": int(time.time() - held["acquired"]),
            "expires_in": int(max(0, held["expires"] - time.time()))}


def running_job(c: sqlite3.Connection) -> sqlite3.Row | None:
    return c.execute("SELECT * FROM jobs WHERE status='running' AND lane=? ORDER BY started_at LIMIT 1", (LANE,)).fetchone()


def expire_lease() -> None:
    """A holder that stopped heartbeating loses the lease, unless one of its own requests is still running."""
    global lease
    if lease is None or lease["expires"] >= time.time():
        return
    with connect() as c:
        live = c.execute("SELECT 1 FROM jobs WHERE status='running' AND lease_id=?", (lease["id"],)).fetchone()
    if not live:
        lease = None


def touch_lease(lid: str | None) -> None:
    """Activity by the holder (a request starting or finishing) keeps the lease alive for another full TTL."""
    if lease is not None and lid and lid == lease["id"]:
        lease["expires"] = max(lease["expires"], time.time() + lease["ttl"])


def try_grant() -> None:
    """Give the lease to the longest-waiting caller once Strata is quiet.

    Always runs on the event loop with no await inside, so the check and the grant are one step.
    """
    global lease
    expire_lease()
    if lease is not None or not lease_waiters:
        return
    first = lease_waiters[0]
    with connect() as c:
        if paused(c) or running_job(c):
            return
        waited_since = datetime.fromtimestamp(first["queued"], timezone.utc).isoformat()
        # A normal job that has been waiting longer than the first waiter goes first: no one starves.
        if c.execute("SELECT 1 FROM jobs WHERE status='queued' AND lane=? AND priority<? AND submitted_at<?",
                     (LANE, INTERACTIVE_PRIORITY, waited_since)).fetchone():
            return
    lease_waiters.pop(0)
    t = time.time()
    lease = {"id": first["id"], "holder": first["holder"], "job": first["job"], "ttl": first["ttl"],
             "acquired": t, "expires": t + first["ttl"]}
    first["event"].set()


def release_lease_id(lid: str) -> bool:
    global lease
    if lease is None or lease["id"] != lid:
        return False
    lease = None
    try_grant()
    poke()
    return True


def typical_seconds() -> int:
    if not recent_seconds:
        return 30
    ordered = sorted(recent_seconds)
    return max(5, min(300, ordered[len(ordered) // 2]))


def busy_snapshot() -> dict[str, Any] | None:
    """What is occupying Strata right now, or None when a new request would start at once."""
    expire_lease()
    with connect() as c:
        run = running_job(c)
        queued = c.execute("SELECT COUNT(*) FROM jobs WHERE status='queued' AND lane=?", (LANE,)).fetchone()[0]
        is_paused = paused(c)
    if not (run or queued or lease or lease_waiters or is_paused):
        return None
    typical = typical_seconds()
    wait = typical * queued
    if run:
        wait += max(5, typical - int(time.time() - datetime.fromisoformat(run["started_at"]).timestamp()))
    if lease:
        # Nobody can say how long an agent run lasts; this is only a rough floor.
        wait = max(wait, 120)
    holder = lease_view(lease)
    return {"active_job": run["title"] if run else (holder["job"] if holder else None),
            "lease_holder": holder["holder"] if holder else None,
            "lease_held_seconds": holder["held_seconds"] if holder else None,
            "queued": queued, "waiting": len(lease_waiters), "paused": is_paused,
            "estimated_wait_seconds": int(min(wait, 900))}


def busy_response(snap: dict[str, Any]) -> JSONResponse:
    who = snap.get("active_job") or snap.get("lease_holder") or "another request"
    wait = snap["estimated_wait_seconds"]
    message = f"model_busy: Strata is busy with {who}; try again in about {wait} seconds"
    return JSONResponse({"error": {"type": "model_busy", "code": "model_busy", "message": message, **snap}},
                        status_code=429, headers={"Retry-After": str(wait)})


def next_job(lane: str) -> sqlite3.Row | None:
    with connect() as c:
        if paused(c):
            return None
        try_grant()
        if lease is not None:
            # While a lease is held only the holder's requests run, plus interactive ones (voice, dream diary).
            r = c.execute(
                "SELECT * FROM jobs WHERE status='queued' AND lane=? AND (lease_id=? OR priority>=?) "
                "ORDER BY priority DESC,position,submitted_at LIMIT 1",
                (lane, lease["id"], INTERACTIVE_PRIORITY),
            ).fetchone()
        else:
            r = c.execute(
                "SELECT * FROM jobs WHERE status='queued' AND lane=? ORDER BY priority DESC,position,submitted_at LIMIT 1",
                (lane,),
            ).fetchone()
        if not r:
            return None
        c.execute("UPDATE jobs SET status='running',started_at=? WHERE id=?", (now(), r["id"]))
        c.commit()
        return c.execute("SELECT * FROM jobs WHERE id=?", (r["id"],)).fetchone()


def track_progress(prog: dict[str, Any], event: bytes) -> None:
    line = event.strip()
    if not line.startswith(b"data:") or line.endswith(b"[DONE]"):
        return
    try:
        data = json.loads(line[5:])
    except ValueError:
        return
    pp = data.get("prompt_progress")
    if pp:
        prog.update(phase="prompt", total=pp.get("total", 0), cache=pp.get("cache", 0),
                    processed=pp.get("processed", 0))
    delta = ((data.get("choices") or [{}])[0] or {}).get("delta") or {}
    if delta.get("content") or delta.get("reasoning_content") or delta.get("tool_calls"):
        prog["phase"] = "thinking" if delta.get("reasoning_content") and not delta.get("content") else "generating"
        prog["generated"] += 1


def ascii_header(value: str) -> str:
    """A header value as plain ASCII. httpx encodes header values as ASCII, so a job title such as "Neon · Chat" would
    fail the request; anything outside printable ASCII becomes a hyphen. The stored title keeps the original."""
    return re.sub(r"[^\x20-\x7e]+", "-", str(value or "")).strip()


async def fetch_upstream(job: sqlite3.Row, body: dict[str, Any]) -> bytes:
    outgoing = dict(body)
    streaming = bool(body.get("stream"))
    if str(job["model"]).lower() in VOICE_MODELS and "chat_template_kwargs" not in outgoing:
        # The old 4B voice names burn small token budgets on hidden reasoning and return empty content.
        outgoing["chat_template_kwargs"] = {"enable_thinking": False}
    if streaming:
        outgoing["return_progress"] = True
    # Only stream upstream when a downstream OpenAI client requested streaming.
    async with httpx.AsyncClient(
        timeout=httpx.Timeout(connect=CONNECT_TIMEOUT, read=READ_TIMEOUT, write=30, pool=10)
    ) as client:
        async with client.stream(
            "POST",
            UPSTREAM + "/v1/chat/completions",
            json=outgoing,
            headers={"X-Deep-Job": ascii_header(job["title"])},
        ) as resp:
            if resp.status_code >= 400:
                detail = await resp.aread()
                raise RuntimeError(f"upstream {resp.status_code}: {detail[:500].decode(errors='replace')}")
            pieces: list[bytes] = []
            prog = progress[job["id"]] = {"phase": "waiting", "total": 0, "cache": 0, "processed": 0,
                                          "generated": 0, "last_activity": time.time()}
            buf = b""

            async def forward(event: bytes) -> None:
                pieces.append(event)
                if b'"finish_reason":' in event and b'"finish_reason":null' not in event.replace(b" ", b""):
                    finished_streams.add(job["id"])
                q = stream_clients.get(job["id"])
                if q is not None:
                    await q.put(event)

            async for piece in resp.aiter_raw():
                if not piece:
                    continue
                prog["last_activity"] = time.time()
                if not streaming:
                    pieces.append(piece)
                    continue
                buf += piece
                while b"\n\n" in buf:
                    event, buf = buf.split(b"\n\n", 1)
                    event += b"\n\n"
                    track_progress(prog, event)
                    if b'"prompt_progress"' in event and b'"content":null' in event.replace(b" ", b""):
                        continue
                    await forward(event)
            if buf:
                await forward(buf)
            return b"".join(pieces)


async def finish_job(job: sqlite3.Row, status: str, started: float,
                     result: bytes | None = None, error: str | None = None) -> None:
    elapsed = max(1, int(time.monotonic() - started))
    with connect() as c:
        c.execute(
            "UPDATE jobs SET status=?,finished_at=?,actual_seconds=?,error=?,response_json=? WHERE id=?",
            (status, now(), elapsed, error, result.decode(errors="replace") if result is not None else None, job["id"]),
        )
        c.commit()
        done = c.execute("SELECT * FROM jobs WHERE id=?", (job["id"],)).fetchone()
    if status == "completed":
        recent_seconds.append(elapsed)
    touch_lease(job["lease_id"])
    q = stream_clients.get(job["id"])
    if q is not None:
        if status == "failed":
            payload = json.dumps({"error": {"message": error or "upstream failed"}}).encode()
            await q.put(b"data: " + payload + b"\n\n")
        await q.put(None)
    await emit(status, done)


async def run_one(job: sqlite3.Row) -> None:
    await emit("started", job)
    started = time.monotonic()
    body = json.loads(job["request_json"])
    cancel_event = asyncio.Event()
    cancel_events[job["id"]] = cancel_event
    task = asyncio.create_task(fetch_upstream(job, body))
    cancel_wait = asyncio.create_task(cancel_event.wait())
    try:
        async with asyncio.timeout(MAX_JOB_SECONDS):
            done, _ = await asyncio.wait({task, cancel_wait}, return_when=asyncio.FIRST_COMPLETED)
        if task in done:
            result = await task
            await finish_job(job, "completed", started, result=result)
        else:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            await finish_job(job, "cancelled", started, error="cancelled by operator")
    except TimeoutError:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await finish_job(job, "failed", started, error=f"upstream exceeded {int(MAX_JOB_SECONDS)} second job deadline")
    except asyncio.CancelledError:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        await finish_job(job, "cancelled", started, error="broker worker stopped")
        raise
    except Exception as e:
        await finish_job(job, "failed", started, error=str(e))
    finally:
        cancel_wait.cancel()
        await asyncio.gather(cancel_wait, return_exceptions=True)
        cancel_events.pop(job["id"], None)
        progress.pop(job["id"], None)
        finished_streams.discard(job["id"])
        stream_clients.pop(job["id"], None)


async def run_worker(lane: str) -> None:
    while True:
        if wake is not None:
            wake.clear()
        job = next_job(lane)
        if not job:
            try:
                if wake is not None:
                    await asyncio.wait_for(wake.wait(), timeout=0.5)
                else:
                    await asyncio.sleep(0.5)
            except TimeoutError:
                pass
            continue
        await run_one(job)


def abort_job(jid: str, reason: str, status: str = "cancelled") -> bool:
    """Stop a job that nobody is waiting for. Queued jobs are closed immediately; running ones are signalled."""
    if jid in finished_streams and reason == "client disconnected":
        return False
    event = cancel_events.get(jid)
    if event is not None:
        event.set()
        return True
    with connect() as c:
        cur = c.execute(
            "UPDATE jobs SET status=?,finished_at=?,error=? WHERE id=? AND status='queued'",
            (status, now(), reason, jid),
        )
        c.commit()
    q = stream_clients.pop(jid, None)
    if q is not None:
        q.put_nowait(None)
    return cur.rowcount > 0


async def purge_old_bodies() -> int:
    """Drop request and answer bodies of finished jobs after BODY_KEEP_SECONDS; the rows (title, timings) stay.

    Agent runs send the whole conversation on every request, so without this the table grows by tens of MB a run.
    Only a one-week band behind the cutoff is looked at, so history older than that is left exactly as it is.
    """
    t = time.time()
    newest = datetime.fromtimestamp(t - BODY_KEEP_SECONDS, timezone.utc).isoformat()
    oldest = datetime.fromtimestamp(t - BODY_KEEP_SECONDS - 7 * 86400, timezone.utc).isoformat()
    purged = 0
    while True:
        with connect() as c:
            cur = c.execute(
                "UPDATE jobs SET request_json='{}',response_json=NULL WHERE id IN ("
                "SELECT id FROM jobs WHERE status IN ('completed','failed','cancelled') AND finished_at<? AND finished_at>? "
                "AND (response_json IS NOT NULL OR request_json<>'{}') LIMIT 100)",
                (newest, oldest),
            )
            c.commit()
        purged += cur.rowcount
        if cur.rowcount < 100:
            return purged
        await asyncio.sleep(0.05)


async def run_reaper() -> None:
    last_purge = 0.0
    while True:
        await asyncio.sleep(30)
        cutoff = datetime.fromtimestamp(time.time() - MAX_QUEUE_SECONDS, timezone.utc).isoformat()
        with connect() as c:
            stale = [r["id"] for r in c.execute("SELECT id FROM jobs WHERE status='queued' AND submitted_at<?", (cutoff,))]
        for jid in stale:
            abort_job(jid, f"queue wait exceeded {int(MAX_QUEUE_SECONDS)} seconds", "failed")
        if time.time() - last_purge > 3600:
            last_purge = time.time()
            try:
                await purge_old_bodies()
            except sqlite3.Error:
                pass


@app.on_event("startup")
async def startup() -> None:
    global wake, wake_loop
    wake, wake_loop = asyncio.Event(), asyncio.get_running_loop()
    connect()
    # Recover work that was marked running when the previous process stopped.
    with connect() as c:
        c.execute("UPDATE jobs SET status='queued',started_at=NULL WHERE status='running'")
        # There is one lane now; jobs queued under the old two-lane layout would never be picked up.
        # Finished jobs keep their old lane label: rewriting them would rewrite every stored body.
        c.execute("UPDATE jobs SET lane=? WHERE status='queued' AND lane<>?", (LANE, LANE))
        c.commit()
    for lane, slots in LANES.items():
        for _ in range(slots):
            worker_tasks.append(asyncio.create_task(run_worker(lane)))
    worker_tasks.append(asyncio.create_task(run_reaper()))


@app.on_event("shutdown")
async def shutdown() -> None:
    for task in worker_tasks:
        task.cancel()
    await asyncio.gather(*worker_tasks, return_exceptions=True)


@app.get("/health")
def health() -> dict[str, Any]:
    with connect() as c:
        c.execute("SELECT 1")
    return {"status": "ok", "service": "27b-job-broker", "upstream": UPSTREAM,
            "gpu_agent": GPU_AGENT,
            "max_job_seconds": MAX_JOB_SECONDS, "read_timeout_seconds": READ_TIMEOUT}


def gpu_headers() -> dict[str, str]:
    if not GPU_AGENT or not GPU_AGENT_TOKEN:
        raise HTTPException(503, "GPU agent is not configured (GPU_AGENT_URL and GPU_AGENT_TOKEN)")
    return {"Authorization": f"Bearer {GPU_AGENT_TOKEN}"}


async def gpu_agent_call(method: str, path: str) -> dict[str, Any]:
    global gpu_last_error
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(620, connect=5)) as client:
            r = await client.request(method, GPU_AGENT + path, headers=gpu_headers())
        if r.status_code >= 400:
            raise RuntimeError(f"agent {r.status_code}: {r.text[:500]}")
        gpu_last_error = None
        return r.json()
    except HTTPException:
        raise
    except Exception as exc:
        gpu_last_error = str(exc)
        raise HTTPException(503, f"GPU agent unavailable: {exc}") from exc


@app.get("/api/gpu")
async def gpu_dashboard() -> dict[str, Any]:
    status = await gpu_agent_call("GET", "/status")
    status["last_error"] = gpu_last_error
    status["current_request"] = gpu_last_request
    status["queue"] = []
    return status


@app.post("/api/gpu/{action}/{workload}")
async def gpu_control(action: str, workload: str) -> dict[str, Any]:
    if action not in {"acquire", "release"} or workload not in {"imagegen", "musicgen"}:
        raise HTTPException(404, "unknown GPU action")
    async with gpu_switch_lock:
        return await gpu_agent_call("POST", f"/{action}/{workload}")


async def ensure_gpu(workload: str) -> None:
    async with gpu_switch_lock:
        state = await gpu_agent_call("GET", "/status")
        if state.get("active_workload") != workload:
            await gpu_agent_call("POST", f"/acquire/{workload}")


async def gpu_proxy(request: Request, workload: str, upstream: str, path: str) -> Response:
    global gpu_last_request
    if not upstream:
        raise HTTPException(503, f"{workload} upstream is not configured")
    if workload in {"imagegen", "musicgen"}:
        await ensure_gpu(workload)
    gpu_last_request = {"kind": workload, "method": request.method, "path": "/" + path,
                        "started_at": now()}
    headers = {k: v for k, v in request.headers.items()
               if k.lower() not in {"host", "content-length", "connection", "authorization"}}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(1800, connect=10)) as client:
            r = await client.request(request.method, upstream + "/" + path,
                                     params=request.query_params, content=await request.body(), headers=headers)
        excluded = {"content-encoding", "transfer-encoding", "connection", "content-length"}
        response_headers = {k: v for k, v in r.headers.items() if k.lower() not in excluded}
        return Response(r.content, status_code=r.status_code, headers=response_headers,
                        media_type=r.headers.get("content-type"))
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"{workload} upstream failed: {exc}") from exc
    finally:
        gpu_last_request = None


@app.api_route("/gpu/image/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def image_proxy(request: Request, path: str) -> Response:
    return await gpu_proxy(request, "imagegen", GPU_IMAGE_UPSTREAM, path)


@app.api_route("/gpu/music/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def music_proxy(request: Request, path: str) -> Response:
    return await gpu_proxy(request, "musicgen", GPU_MUSIC_UPSTREAM, path)


@app.api_route("/gpu/whisper/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def whisper_proxy(request: Request, path: str) -> Response:
    # Whisper is resident and preemptible; foreground acquisition controls its lifecycle.
    return await gpu_proxy(request, "whisper", GPU_WHISPER_UPSTREAM, path)


def public(row: sqlite3.Row) -> dict[str, Any]:
    d = rj(row)
    d.pop("request_json", None)
    d.pop("response_json", None)
    pr = progress.get(d["id"]) if d.get("status") == "running" else None
    if pr:
        d["progress"] = {**pr, "idle_seconds": int(time.time() - pr["last_activity"])}
        del d["progress"]["last_activity"]
    return d


@app.get("/api/queue")
def queue() -> dict[str, Any]:
    with connect() as c:
        rows = c.execute(
            "SELECT * FROM jobs WHERE status IN ('queued','running') ORDER BY priority DESC,position,submitted_at"
        ).fetchall()
        is_paused = paused(c)
    lanes = {
        lane: {
            "concurrency": slots,
            "active": [public(r) for r in rows if r["lane"] == lane and r["status"] == "running"],
            "queued": [public(r) for r in rows if r["lane"] == lane and r["status"] == "queued"],
        }
        for lane, slots in LANES.items()
    }
    big = lanes[LANE]
    active = big["active"][0] if big["active"] else None
    return {"worker": {"state": "busy" if active else "idle", "active_job": active},
            "paused": is_paused, "queue": big["queued"], "lanes": lanes,
            "lease": lease_view(lease),
            "lease_waiting": [{"holder": w["holder"], "job": w["job"], "waiting_seconds": int(time.time() - w["queued"])}
                              for w in lease_waiters]}


def number(value: Any, default: float, low: float, high: float) -> float:
    try:
        return max(low, min(high, float(value)))
    except (TypeError, ValueError):
        return default


async def json_body(request: Request) -> dict[str, Any]:
    try:
        body = await request.json()
    except ValueError:
        return {}
    return body if isinstance(body, dict) else {}


@app.get("/api/lease")
async def get_lease() -> dict[str, Any]:
    expire_lease()
    return {"lease": lease_view(lease),
            "waiting": [{"holder": w["holder"], "job": w["job"], "waiting_seconds": int(time.time() - w["queued"])}
                        for w in lease_waiters]}


@app.post("/api/lease")
async def acquire_lease(request: Request):
    """Reserve Strata for one caller's whole agent run. wait_seconds 0 fails at once with 429 model_busy."""
    b = await json_body(request)
    holder = str(b.get("holder") or "unknown")[:80]
    label = str(b.get("job") or holder)[:200]
    ttl = number(b.get("ttl"), LEASE_DEFAULT_TTL, 10, LEASE_MAX_TTL)
    wait = number(b.get("wait_seconds"), 0, 0, MAX_QUEUE_SECONDS)
    # A caller may choose its own id so it can put it in a config file before the lease is granted.
    wanted = str(b.get("id") or "")
    if wanted and not re.fullmatch(r"[A-Za-z0-9_-]{8,64}", wanted):
        return JSONResponse({"error": {"type": "bad_request", "message": "id must be 8-64 letters, digits, - or _"}}, status_code=400)
    if wanted and ((lease is not None and lease["id"] == wanted) or any(w["id"] == wanted for w in lease_waiters)):
        return JSONResponse({"error": {"type": "bad_request", "message": "lease id already in use"}}, status_code=409)
    if wait <= 0:
        snap = busy_snapshot()
        if snap:
            return busy_response(snap)
    waiter = {"id": wanted or uuid.uuid4().hex, "holder": holder, "job": label, "ttl": ttl, "queued": time.time(),
              "event": asyncio.Event()}
    lease_waiters.append(waiter)
    delivered = False
    try:
        try_grant()
        if not waiter["event"].is_set() and wait > 0:
            try:
                await asyncio.wait_for(waiter["event"].wait(), timeout=wait)
            except TimeoutError:
                pass
        if waiter in lease_waiters:
            lease_waiters.remove(waiter)
        if lease is not None and lease["id"] == waiter["id"]:
            delivered = True
            return JSONResponse({"lease": lease_view(lease)})
        return busy_response(busy_snapshot() or {"active_job": None, "lease_holder": None, "lease_held_seconds": None,
                                                 "queued": 0, "waiting": 0, "paused": False,
                                                 "estimated_wait_seconds": 5})
    finally:
        if waiter in lease_waiters:
            lease_waiters.remove(waiter)
        if not delivered:
            # Granted a moment before the caller hung up: do not leave Strata reserved for nobody.
            release_lease_id(waiter["id"])


@app.post("/api/lease/{lid}/renew")
async def renew_lease(lid: str, request: Request):
    global lease
    if lease is None or lease["id"] != lid:
        return JSONResponse({"error": {"type": "lease_gone", "message": "lease expired or was released"}}, status_code=404)
    b = await json_body(request)
    if "ttl" in b:
        lease["ttl"] = number(b.get("ttl"), lease["ttl"], 10, LEASE_MAX_TTL)
    lease["expires"] = time.time() + lease["ttl"]
    return {"lease": lease_view(lease)}


@app.delete("/api/lease/{lid}")
async def release_lease(lid: str):
    return {"released": release_lease_id(lid)}

@app.get("/api/jobs/{jid}")
def get_job(jid: str) -> dict[str, Any]:
    with connect() as c:
        r = c.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
    if not r:
        raise HTTPException(404, "job not found")
    d = rj(r)
    d.pop("request_json", None)
    return {"job": d}


def create_job(c: sqlite3.Connection, body: dict[str, Any], rid: str, title: str, priority: int = 0,
               lease_id: str | None = None) -> sqlite3.Row:
    existing = c.execute("SELECT * FROM jobs WHERE request_id=?", (rid,)).fetchone()
    if existing:
        return existing
    pos = c.execute(
        "SELECT COALESCE(MAX(position),0)+1 FROM jobs WHERE status IN ('queued','running')"
    ).fetchone()[0]
    jid = str(uuid.uuid4())
    model = str(body.get("model", "deep"))
    c.execute(
        """INSERT INTO jobs (id,request_id,title,status,priority,position,session_key,model,submitted_at,request_json,lane,lease_id)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (jid, rid, title[:200], "queued", priority, pos, None, model, now(), json.dumps(body), lane_for(model), lease_id),
    )
    c.commit()
    poke()
    return c.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()


@app.post("/api/jobs")
async def submit(request: Request) -> JSONResponse:
    b = await request.json()
    rid = str(b.get("requestId") or uuid.uuid4())
    title = str(b.get("title") or "27B job")[:200]
    model = str(b.get("model") or "deep")
    req = b.get("request") or {
        k: b[k] for k in ("model", "messages", "stream", "max_tokens", "temperature") if k in b
    }
    req.setdefault("model", model)
    req.setdefault("stream", False)
    with connect() as c:
        row = create_job(c, req, rid, title)
    await emit("submitted", row)
    return JSONResponse({"job": rj(row)}, status_code=202)


async def stream_job(jid: str, q: asyncio.Queue):
    finished = False
    try:
        while True:
            try:
                piece = await asyncio.wait_for(q.get(), timeout=15)
            except TimeoutError:
                yield b": keep-alive\n\n"
                continue
            if piece is None:
                finished = True
                break
            yield piece
    finally:
        if not finished:
            abort_job(jid, "client disconnected")


@app.get("/v1/models")
async def models() -> Response:
    async with httpx.AsyncClient(timeout=30) as client:
        r = await client.get(UPSTREAM + "/v1/models")
    return Response(r.content, status_code=r.status_code, media_type="application/json")


@app.post("/v1/embeddings")
async def embeddings(request: Request) -> Response:
    async with httpx.AsyncClient(timeout=60) as client:
        r = await client.post(UPSTREAM + "/v1/embeddings", content=await request.body(),
                              headers={"Content-Type": "application/json"})
    return Response(r.content, status_code=r.status_code, media_type="application/json")


SHORT_BACKGROUND_PREFIXES = ("You are keeping a dream diary.",)


def is_short_background(body: dict) -> bool:
    """Dream-diary completions hit a hard 60s client timeout, so they jump the queue."""
    for m in body.get("messages") or []:
        if m.get("role") in ("system", "developer"):
            c = m.get("content")
            return isinstance(c, str) and c.lstrip().startswith(SHORT_BACKGROUND_PREFIXES)
    return False


@app.post("/v1/chat/completions")
async def completions(request: Request):
    body = await request.json()
    rid = request.headers.get("X-Request-ID") or str(uuid.uuid4())
    title = request.headers.get("X-Deep-Job") or "OpenAI request"
    raw_priority = (request.headers.get("X-Deep-Priority") or "0").strip().lower()
    try:
        priority = PRIORITY_NAMES.get(raw_priority, int(raw_priority) if raw_priority.lstrip("-").isdigit() else 0)
    except ValueError:
        priority = 0
    if priority == 0 and is_short_background(body):
        priority = 3
    priority = max(-5, min(5, priority))
    expire_lease()
    held_id = (request.headers.get("X-Deep-Lease") or "").strip()
    lease_id = held_id if lease is not None and held_id == lease["id"] else None
    if lease_id is None and request.headers.get("X-Deep-NoQueue", "").strip().lower() in {"1", "true", "yes"}:
        # Fail fast instead of queueing: the caller has its own model to fall back on.
        snap = busy_snapshot()
        if snap:
            return busy_response(snap)
    touch_lease(lease_id)
    with connect() as c:
        row = create_job(c, body, rid, title, priority, lease_id)
    jid = row["id"]
    if body.get("stream"):
        q = stream_clients.setdefault(jid, asyncio.Queue())
        return StreamingResponse(stream_job(jid, q), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
    try:
        while True:
            with connect() as c:
                r = c.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
            if r["status"] in ("completed", "failed", "cancelled"):
                break
            if await request.is_disconnected():
                abort_job(jid, "client disconnected")
                return JSONResponse({"error": {"message": "client disconnected"}}, status_code=499)
            await asyncio.sleep(0.25)
    except asyncio.CancelledError:
        abort_job(jid, "client disconnected")
        raise
    if r["status"] != "completed":
        code = 504 if r["status"] == "failed" and "deadline" in (r["error"] or "") else 502
        return JSONResponse({"error": {"message": r["error"] or r["status"]}}, status_code=code)
    return JSONResponse(json.loads(r["response_json"]))


@app.patch("/api/jobs/{jid}/position")
async def reorder(jid: str, request: Request):
    b = await request.json()
    before = b.get("beforeJobId")
    with connect() as c:
        job = c.execute("SELECT * FROM jobs WHERE id=? AND status='queued'", (jid,)).fetchone()
        if not job:
            raise HTTPException(404, "queued job not found")
        if before:
            t = c.execute("SELECT position FROM jobs WHERE id=? AND status='queued'", (before,)).fetchone()
            if not t:
                raise HTTPException(404, "target job not found")
            pos = t["position"]
        else:
            pos = c.execute("SELECT COALESCE(MAX(position),0)+1 FROM jobs WHERE status='queued'").fetchone()[0]
        c.execute("UPDATE jobs SET position=position+1 WHERE status='queued' AND position>=? AND id<>?", (pos, jid))
        c.execute("UPDATE jobs SET position=? WHERE id=?", (pos, jid))
        c.commit()
        row = c.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
    await emit("reordered", row)
    return {"job": rj(row)}


@app.post("/api/jobs/{jid}/cancel")
async def cancel(jid: str):
    with connect() as c:
        r = c.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
        if not r:
            raise HTTPException(404, "job not found")
        if r["status"] == "queued":
            c.execute("UPDATE jobs SET status='cancelled',finished_at=?,error=? WHERE id=?",
                      (now(), "cancelled by operator", jid))
            c.commit()
            row = c.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
            emit_sync("cancelled", row)
            return {"job": rj(row)}
        if r["status"] != "running":
            raise HTTPException(409, f"job is already {r['status']}")
    event = cancel_events.get(jid)
    if event is None:
        raise HTTPException(409, "running job is no longer cancellable")
    event.set()
    for _ in range(40):
        await asyncio.sleep(0.05)
        with connect() as c:
            row = c.execute("SELECT * FROM jobs WHERE id=?", (jid,)).fetchone()
        if row["status"] != "running":
            return {"job": rj(row)}
    raise HTTPException(504, "cancellation requested but upstream did not stop")


@app.post("/api/queue/{action}")
async def pause_resume(action: str):
    if action not in {"pause", "resume"}:
        raise HTTPException(404, "unknown queue action")
    value = "1" if action == "pause" else "0"
    with connect() as c:
        c.execute("INSERT INTO settings(key,value) VALUES('paused',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                  (value,))
        c.commit()
    await emit(action)
    return {"paused": value == "1"}


@app.get("/api/events")
async def sse():
    async def gen():
        while True:
            event = await events.get()
            yield "data: " + json.dumps(event) + "\n\n"
    return StreamingResponse(gen(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "Connection": "keep-alive"})


@app.get("/")
def dashboard():
    return FileResponse(
        ROOT / "dashboard" / "index.html",
        headers={
            "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
            "Pragma": "no-cache",
            "Expires": "0",
        },
    )
