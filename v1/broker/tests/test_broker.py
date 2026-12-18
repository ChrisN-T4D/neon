import asyncio
import importlib
import json
import os
import sys
import time

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))


@pytest.fixture()
def broker(tmp_path, monkeypatch):
    monkeypatch.setenv("BROKER_DB", str(tmp_path / "q.sqlite3"))
    import app.main as m
    m = importlib.reload(m)
    calls = []

    async def fake_upstream(job, body):
        calls.append(job["title"])
        await asyncio.sleep(float(body.get("delay", 0)))
        return json.dumps({"choices": [{"message": {"content": "ok"}}]}).encode()

    monkeypatch.setattr(m, "fetch_upstream", fake_upstream)
    with TestClient(m.app) as client:
        yield m, client, calls


def post(client, model, title, **extra):
    return client.post("/v1/chat/completions", json={"model": model, "messages": [], **extra},
                       headers={"X-Deep-Job": title, "X-Request-ID": title})


def test_every_model_name_shares_one_single_slot_lane(broker):
    m, _, _ = broker
    assert m.LANES == {"27b": 1}
    for name in ("voice", "Qwen3.5-4B", "deep", "strata", "qwen3.8-27b-instruct"):
        assert m.lane_for(name) == "27b"


def test_completion_roundtrip_and_lane(broker):
    m, client, _ = broker
    assert post(client, "voice", "v1").json()["choices"][0]["message"]["content"] == "ok"
    with m.connect() as c:
        assert c.execute("SELECT lane,status FROM jobs WHERE title='v1'").fetchone()["lane"] == "27b"


def test_queue_hides_request_bodies(broker):
    m, client, _ = broker
    post(client, "deep", "x")
    d = client.get("/api/queue").json()
    assert set(d["lanes"]) == {"27b"}
    assert d["lease"] is None
    assert "request_json" not in json.dumps(d)


def test_priority_orders_queue(broker):
    m, client, calls = broker
    client.post("/api/queue/pause")
    with m.connect() as c:
        m.create_job(c, {"model": "deep"}, "low", "low", -1)
        m.create_job(c, {"model": "deep"}, "norm", "norm", 0)
        m.create_job(c, {"model": "deep"}, "high", "high", 1)
    client.post("/api/queue/resume")
    deadline = time.time() + 10
    while len(calls) < 3 and time.time() < deadline:
        time.sleep(0.1)
    assert calls == ["high", "norm", "low"]


def test_abort_queued_job_closes_it(broker):
    m, client, _ = broker
    client.post("/api/queue/pause")
    with m.connect() as c:
        row = m.create_job(c, {"model": "deep"}, "orphan", "orphan")
    assert m.abort_job(row["id"], "client disconnected")
    with m.connect() as c:
        r = c.execute("SELECT status,error FROM jobs WHERE id=?", (row["id"],)).fetchone()
    assert (r["status"], r["error"]) == ("cancelled", "client disconnected")


def test_failed_abort_records_reason(broker):
    m, client, _ = broker
    client.post("/api/queue/pause")
    with m.connect() as c:
        row = m.create_job(c, {"model": "deep"}, "old", "old")
    m.abort_job(row["id"], "queue wait exceeded", "failed")
    with m.connect() as c:
        r = c.execute("SELECT status,error FROM jobs WHERE id=?", (row["id"],)).fetchone()
    assert (r["status"], r["error"]) == ("failed", "queue wait exceeded")

def test_dream_diary_gets_priority():
    from app import main
    assert main.is_short_background({"messages": [{"role": "system", "content": "You are keeping a dream diary. Write"}]})
    assert not main.is_short_background({"messages": [{"role": "system", "content": "You are a personal assistant"}]})


def test_track_progress_parses_prompt_and_tokens():
    from app import main
    prog = {"phase": "waiting", "total": 0, "cache": 0, "processed": 0, "generated": 0}
    main.track_progress(prog, b'data: {"choices":[{"delta":{"content":null}}],"prompt_progress":{"total":100,"cache":10,"processed":40}}\n\n')
    assert (prog["phase"], prog["total"], prog["processed"], prog["cache"]) == ("prompt", 100, 40, 10)
    main.track_progress(prog, b'data: {"choices":[{"delta":{"reasoning_content":"hm"}}]}\n\n')
    assert prog["phase"] == "thinking" and prog["generated"] == 1
    main.track_progress(prog, b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n')
    assert prog["phase"] == "generating" and prog["generated"] == 2


def test_gpu_status_requires_configured_token(broker, monkeypatch):
    m, client, _ = broker
    monkeypatch.setattr(m, "GPU_AGENT_TOKEN", "")
    r = client.get("/api/gpu")
    assert r.status_code == 503
    assert "token" in r.json()["detail"].lower()


def test_gpu_proxy_says_so_when_no_upstream_is_configured(broker, monkeypatch):
    m, client, _ = broker
    monkeypatch.setattr(m, "GPU_IMAGE_UPSTREAM", "")
    monkeypatch.setattr(m, "GPU_AGENT", "")
    r = client.post("/gpu/image/prompt", json={})
    assert r.status_code == 503 and "not configured" in r.json()["detail"]
    r = client.get("/api/gpu")
    assert r.status_code == 503 and "not configured" in r.json()["detail"]


def test_gpu_control_validates_action_before_agent_call(broker):
    _, client, _ = broker
    assert client.post("/api/gpu/start/imagegen").status_code == 404
    assert client.post("/api/gpu/acquire/frigate").status_code == 404


def start_slow(client, model, title, seconds, **headers):
    """Run a slow request in the background so the lane is occupied."""
    import threading
    result = {}

    def go():
        r = client.post("/v1/chat/completions", json={"model": model, "messages": [], "delay": seconds},
                        headers={"X-Deep-Job": title, "X-Request-ID": title, **headers})
        result["r"] = r

    t = threading.Thread(target=go)
    t.start()
    return t, result


def wait_running(m, title):
    deadline = time.time() + 5
    while time.time() < deadline:
        with m.connect() as c:
            if c.execute("SELECT 1 FROM jobs WHERE title=? AND status='running'", (title,)).fetchone():
                return
        time.sleep(0.05)
    raise AssertionError(f"{title} never started")


def test_two_voice_requests_do_not_run_at_once(broker):
    # The old 4B lane allowed two at a time; both names are now Strata, which has one slot.
    m, client, _ = broker
    t1, _ = start_slow(client, "voice", "a", 0.6)
    wait_running(m, "a")
    t2, _ = start_slow(client, "qwen3.5-4b", "b", 0.1)
    time.sleep(0.2)
    with m.connect() as c:
        assert c.execute("SELECT COUNT(*) FROM jobs WHERE status='running'").fetchone()[0] == 1
    t1.join(); t2.join()


def test_no_queue_request_gets_429_while_busy_and_runs_when_idle(broker):
    m, client, _ = broker
    r = post(client, "deep", "idle-first")
    assert r.status_code == 200
    t, _ = start_slow(client, "deep", "long-job", 0.8)
    wait_running(m, "long-job")
    r = client.post("/v1/chat/completions", json={"model": "strata", "messages": []},
                    headers={"X-Deep-NoQueue": "1", "X-Deep-Job": "antigravity"})
    assert r.status_code == 429
    err = r.json()["error"]
    assert err["type"] == "model_busy" and err["active_job"] == "long-job"
    assert int(r.headers["Retry-After"]) == err["estimated_wait_seconds"] >= 1
    with m.connect() as c:
        # The refused request was never queued.
        assert c.execute("SELECT COUNT(*) FROM jobs WHERE title='antigravity'").fetchone()[0] == 0
    t.join()
    r = client.post("/v1/chat/completions", json={"model": "strata", "messages": []},
                    headers={"X-Deep-NoQueue": "1", "X-Deep-Job": "antigravity"})
    assert r.status_code == 200


def test_lease_blocks_others_and_runs_holder_requests(broker):
    m, client, calls = broker
    got = client.post("/api/lease", json={"holder": "neon-opencode", "job": "chat 1", "ttl": 30})
    assert got.status_code == 200
    lid = got.json()["lease"]["id"]
    assert client.get("/api/queue").json()["lease"]["holder"] == "neon-opencode"
    # A fail-fast caller is refused, naming the holder.
    r = client.post("/v1/chat/completions", json={"model": "deep", "messages": []},
                    headers={"X-Deep-NoQueue": "1"})
    assert r.status_code == 429 and r.json()["error"]["lease_holder"] == "neon-opencode"
    # A second fail-fast lease is refused too.
    assert client.post("/api/lease", json={"holder": "other"}).status_code == 429
    # An ordinary caller waits; the holder's requests go straight through.
    t, res = start_slow(client, "deep", "background", 0)
    time.sleep(0.4)
    assert "background" not in calls
    h = client.post("/v1/chat/completions", json={"model": "strata", "messages": []},
                    headers={"X-Deep-Lease": lid, "X-Deep-Job": "holder-step", "X-Request-ID": "holder-step"})
    assert h.status_code == 200 and "holder-step" in calls and "background" not in calls
    assert client.delete(f"/api/lease/{lid}").json() == {"released": True}
    t.join(timeout=5)
    assert res["r"].status_code == 200 and "background" in calls
    assert client.get("/api/queue").json()["lease"] is None


def test_interactive_priority_runs_between_holder_requests(broker):
    m, client, calls = broker
    lid = client.post("/api/lease", json={"holder": "agent"}).json()["lease"]["id"]
    t, res = start_slow(client, "voice", "voice-turn", 0, **{"X-Deep-Priority": "high"})
    t.join(timeout=5)
    assert res["r"].status_code == 200 and "voice-turn" in calls
    client.delete(f"/api/lease/{lid}")


def test_lease_renew_release_and_expiry(broker):
    m, client, _ = broker
    lid = client.post("/api/lease", json={"holder": "agent", "ttl": 10}).json()["lease"]["id"]
    assert client.post(f"/api/lease/{lid}/renew", json={}).status_code == 200
    assert client.post("/api/lease/nope/renew", json={}).status_code == 404
    assert client.delete("/api/lease/nope").json() == {"released": False}
    m.lease["expires"] = time.time() - 1
    m.expire_lease()
    assert client.get("/api/queue").json()["lease"] is None
    assert client.post(f"/api/lease/{lid}/renew", json={}).status_code == 404


def test_lease_survives_expiry_while_its_request_runs(broker):
    m, client, _ = broker
    lid = client.post("/api/lease", json={"holder": "agent", "ttl": 10}).json()["lease"]["id"]
    t, _ = start_slow(client, "deep", "step", 0.8, **{"X-Deep-Lease": lid})
    wait_running(m, "step")
    m.lease["expires"] = time.time() - 1
    m.expire_lease()
    assert m.lease is not None
    t.join()
    client.delete(f"/api/lease/{lid}")


def test_waiting_lease_is_granted_when_the_lane_frees(broker):
    m, client, _ = broker
    t, _ = start_slow(client, "deep", "running-now", 0.6)
    wait_running(m, "running-now")
    start = time.time()
    r = client.post("/api/lease", json={"holder": "chat", "wait_seconds": 10})
    assert r.status_code == 200 and time.time() - start >= 0.3
    client.delete(f"/api/lease/{r.json()['lease']['id']}")
    t.join()


def test_waiting_lease_times_out_with_429(broker):
    m, client, _ = broker
    first = client.post("/api/lease", json={"holder": "one"}).json()["lease"]["id"]
    r = client.post("/api/lease", json={"holder": "two", "wait_seconds": 0.5})
    assert r.status_code == 429 and r.json()["error"]["lease_holder"] == "one"
    assert client.get("/api/lease").json()["waiting"] == []
    client.delete(f"/api/lease/{first}")


def test_longer_waiting_normal_job_is_not_starved_by_a_lease_waiter(broker):
    m, client, calls = broker
    client.post("/api/queue/pause")
    with m.connect() as c:
        m.create_job(c, {"model": "deep"}, "older", "older")
    waiter = {"id": "w1", "holder": "late", "job": "late", "ttl": 30, "queued": time.time(),
              "event": asyncio.Event()}
    m.lease_waiters.append(waiter)
    m.try_grant()
    assert m.lease is None  # the older normal job goes first
    m.lease_waiters.remove(waiter)


def test_migration_moves_old_lane_queued_jobs(tmp_path, monkeypatch):
    monkeypatch.setenv("BROKER_DB", str(tmp_path / "old.sqlite3"))
    import app.main as m
    m = importlib.reload(m)
    with m.connect() as c:
        m.create_job(c, {"model": "voice"}, "stuck", "stuck")
        c.execute("UPDATE jobs SET lane='4b'")
        c.commit()
    with TestClient(m.app):
        pass
    with m.connect() as c:
        assert c.execute("SELECT lane FROM jobs WHERE title='stuck'").fetchone()["lane"] == "27b"


def test_old_bodies_are_dropped_but_rows_stay(broker):
    m, client, _ = broker
    old = time.time() - m.BODY_KEEP_SECONDS - 3600
    from datetime import datetime, timezone
    when = datetime.fromtimestamp(old, timezone.utc).isoformat()
    with m.connect() as c:
        row = m.create_job(c, {"model": "deep", "messages": ["x" * 1000]}, "ancient", "ancient")
        c.execute("UPDATE jobs SET status='completed',finished_at=?,response_json='{\"big\":1}' WHERE id=?", (when, row["id"]))
        c.commit()
    assert asyncio.run(m.purge_old_bodies()) == 1
    with m.connect() as c:
        r = c.execute("SELECT title,request_json,response_json FROM jobs WHERE id=?", (row["id"],)).fetchone()
    assert (r["title"], r["request_json"], r["response_json"]) == ("ancient", "{}", None)


def test_lease_accepts_a_caller_chosen_id_and_rejects_bad_or_duplicate_ones(broker):
    _, client, _ = broker
    ok = client.post("/api/lease", json={"holder": "t", "id": "run-abc12345", "wait_seconds": 0})
    assert ok.status_code == 200 and ok.json()["lease"]["id"] == "run-abc12345"
    assert client.post("/api/lease", json={"holder": "t", "id": "run-abc12345", "wait_seconds": 0}).status_code == 409
    assert client.post("/api/lease", json={"holder": "t", "id": "no spaces!", "wait_seconds": 0}).status_code == 400
    assert client.delete("/api/lease/run-abc12345").json() == {"released": True}


def test_job_titles_with_non_ascii_are_sent_upstream_as_plain_ascii(broker):
    import httpx
    m, _, _ = broker
    assert m.ascii_header("Neon \u00b7 OpenCode") == "Neon - OpenCode"
    assert m.ascii_header("Caf\u00e9 run") == "Caf- run"
    assert m.ascii_header("\u65e5\u672c\u8a9e") == "-"
    assert m.ascii_header(None) == ""
    # httpx is what encodes the header upstream; the raw title would raise "'ascii' codec can't encode".
    with pytest.raises(UnicodeEncodeError):
        httpx.Request("POST", "http://x/", headers={"X-Deep-Job": "Neon \u00b7 OpenCode"})
    httpx.Request("POST", "http://x/", headers={"X-Deep-Job": m.ascii_header("Neon \u00b7 OpenCode")})
