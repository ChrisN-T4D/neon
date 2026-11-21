"""Approval cards on the phone: the `approval` / `approval_cancel` frames (MCP tools phone_approval, phone_approval_cancel), the strict `decision`
frame from the phone, and the forward to the shell's /phone/answer."""
import asyncio
import json
from pathlib import Path

import httpx
import pytest

from phone_gateway import assist
from phone_gateway.audit import AuditLog
from phone_gateway.auth import DeviceStore
from phone_gateway.gateway import Gateway
from phone_gateway.policy import Policy, hash_token, load_tools
from phone_gateway.protocol import Decision, ProtocolError, parse_device_message
from test_gateway import connect, pem, wait_connected
from cryptography.hazmat.primitives.asymmetric import ec

TOOLS = Path(__file__).resolve().parent.parent / "tools.yaml"
CARD = {"askId": "ask-abc12-x9z1", "question": 'Add the to-do "Email the dean" to todo.alex', "details": ["Due 2026-11-10"], "reason": "You said to follow up", "mode": "quick", "expires_ms": 600000}


class FakeNeon:
    """Stands in for the shell: records what was forwarded; answers with `reply`, or raises `exc`."""

    def __init__(self, reply=None, exc=None):
        self.calls, self.reply, self.exc = [], reply or {"ok": True, "outcome": "done", "text": "Approved"}, exc

    async def decide(self, ask_id, choice, via):
        self.calls.append((ask_id, choice, via))
        if self.exc:
            raise self.exc
        return self.reply


@pytest.fixture
def env(tmp_path):
    store = DeviceStore(tmp_path / "d.db")
    policy = Policy(load_tools(TOOLS), {"shell": {"token_sha256": hash_token("s"), "tools": ["phone_notify", "phone_approval", "phone_approval_cancel"]},
                                         "claude": {"token_sha256": hash_token("c"), "tools": ["*"]},
                                         "wire": {"token_sha256": hash_token("w"), "tools": ["phone.approval"]}}, tmp_path / "lock")
    audit = AuditLog(tmp_path / "a.db")
    neon = FakeNeon()
    gw = Gateway(store, policy, audit, neon=neon)
    key = ec.generate_private_key(ec.SECP256R1())
    dev = store.complete_pairing(store.create_pairing("phone1"), "phone1", pem(key))
    return gw, audit, neon, key, dev


async def frame(ws, type_, timeout=2):
    """The next frame of this type sent to the phone (others, such as `ready`, are skipped)."""
    while True:
        m = await asyncio.wait_for(ws.sent.get(), timeout)
        if m["type"] == type_:
            return m


async def online(env):
    gw, audit, neon, key, dev = env
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    return ws, task


# ---------------------------------------------------------------- the decision frame is strict

def ok_decision(**over):
    return json.dumps({"v": 1, "type": "decision", "askId": "ask-abc12-x9z1", "choice": "Approve", "via": "notification", **over})


def test_decision_parses_the_documented_shape():
    m = parse_device_message(ok_decision())
    assert isinstance(m, Decision) and (m.askId, m.choice, m.via) == ("ask-abc12-x9z1", "Approve", "notification")
    assert parse_device_message(ok_decision(choice="Deny", via="overlay")).via == "overlay"
    assert isinstance(parse_device_message(ok_decision(extra="ignored")), Decision)   # additive fields are ignored, like every frame


@pytest.mark.parametrize("over", [
    {"choice": "approve"}, {"choice": "APPROVE"}, {"choice": "Maybe"}, {"choice": ""}, {"choice": True}, {"choice": None}, {"choice": ["Approve"]},
    {"via": "sms"}, {"via": "Notification"}, {"via": ""}, {"via": None}, {"via": 1},
    {"askId": ""}, {"askId": "a b"}, {"askId": "../x"}, {"askId": "ask\n"}, {"askId": "a" * 121}, {"askId": 7}, {"askId": None}, {"askId": ["x"]}, {"askId": "ask;rm"},
])
def test_decision_rejects_anything_else(over):
    with pytest.raises(ProtocolError):
        parse_device_message(ok_decision(**over))


@pytest.mark.parametrize("missing", ["askId", "choice", "via"])
def test_decision_needs_every_field(missing):
    obj = json.loads(ok_decision())
    del obj[missing]
    with pytest.raises(ProtocolError):
        parse_device_message(json.dumps(obj))


def test_decision_id_length_limits():
    assert parse_device_message(ok_decision(askId="a" * 120)).askId == "a" * 120
    assert parse_device_message(ok_decision(askId="A.b_c:d-1")).askId == "A.b_c:d-1"


# ---------------------------------------------------------------- tools: phone_approval / phone_approval_cancel

async def test_phone_approval_becomes_an_approval_frame(env):
    gw, audit, neon, key, dev = env
    ws, task = await online(env)
    res = await gw.call_tool("shell", "phone.approval", dict(CARD))
    assert res == {"ok": True, "data": {"sent": True}}
    f = await frame(ws, "approval")
    assert f == {"v": 1, "type": "approval", **CARD}
    row = audit.tail(1)[0]
    assert (row["agent"], row["tool"], row["status"], row["tier"], row["device"]) == ("shell", "phone.approval", "ok", "auto", "phone1")
    assert "Email the dean" not in row["args_redacted"] and "follow up" not in row["args_redacted"] and "2026-11-10" not in row["args_redacted"]
    assert CARD["askId"] in row["args_redacted"] and "quick" in row["args_redacted"]
    await ws.close(); await task


async def test_phone_approval_defaults_and_optional_reason(env):
    gw, *_ = env
    ws, task = await online(env)
    await gw.call_tool("shell", "phone.approval", {"askId": "ask-1", "question": "Run it?", "mode": "details", "expires_ms": 5000})
    f = await frame(ws, "approval")
    assert f["details"] == [] and "reason" not in f and f["mode"] == "details" and f["expires_ms"] == 5000
    await ws.close(); await task


async def test_phone_approval_cancel_becomes_a_cancel_frame(env):
    gw, audit, *_ = env
    ws, task = await online(env)
    res = await gw.call_tool("shell", "phone.approval_cancel", {"askId": CARD["askId"]})
    assert res["ok"] is True
    assert await frame(ws, "approval_cancel") == {"v": 1, "type": "approval_cancel", "askId": CARD["askId"]}
    assert audit.tail(1)[0]["tool"] == "phone.approval_cancel"
    await ws.close(); await task


@pytest.mark.parametrize("over", [
    {"mode": "instant"}, {"mode": None}, {"askId": "bad id"}, {"askId": ""}, {"question": ""}, {"question": "q" * 401}, {"expires_ms": 0}, {"expires_ms": 999}, {"expires_ms": 3_600_001},
    {"expires_ms": "600000"}, {"details": "one line"}, {"details": ["x"] * 11}, {"details": ["x" * 501]}, {"details": [1]}, {"reason": "r" * 301}, {"extra": 1},
])
async def test_phone_approval_validates_strictly(env, over):
    gw, audit, *_ = env
    ws, task = await online(env)
    res = await gw.call_tool("shell", "phone.approval", {**CARD, **over})
    assert res["ok"] is False and res["error"]["code"] == "bad_args"
    assert ws.sent.empty() or (await ws.sent.get())["type"] != "approval"
    await ws.close(); await task


async def test_a_star_allowlist_does_not_cover_the_approval_tools(env):
    gw, *_ = env
    ws, task = await online(env)
    for tool, args in (("phone.approval", CARD), ("phone.approval_cancel", {"askId": "ask-1"})):
        res = await gw.call_tool("claude", tool, dict(args))
        assert res["ok"] is False and res["error"]["code"] == "denied", tool
    assert "phone.approval" not in gw.policy.visible_tools("claude") and "phone.approval_cancel" not in gw.policy.visible_tools("claude")
    assert "phone.torch" in gw.policy.visible_tools("claude"), "a * allowlist still covers everything else"
    assert {"phone.approval", "phone.approval_cancel"} <= set(gw.policy.visible_tools("shell"))
    assert gw.policy.agent_may("wire", "phone_approval") and not gw.policy.agent_may("wire", "phone_approval_cancel"), "wire and MCP spellings both name the tool"
    await asyncio.sleep(0.05)
    assert all(m["type"] not in ("approval", "approval_cancel") for m in list(ws.sent._queue))
    await ws.close(); await task


async def test_phone_approval_when_the_phone_is_offline(env):
    gw, *_ = env
    res = await gw.call_tool("shell", "phone.approval", dict(CARD))
    assert res["ok"] is False and res["error"]["code"] == "offline"


# ---------------------------------------------------------------- decision frames reach the shell

async def test_decision_is_forwarded_to_the_shell_audited_and_answered(env):
    gw, audit, neon, key, dev = env
    ws, task = await online(env)
    ws.feed(ok_decision())
    r = await frame(ws, "decision_result")
    assert r == {"v": 1, "type": "decision_result", "askId": "ask-abc12-x9z1", "ok": True, "outcome": "done"}
    assert neon.calls == [("ask-abc12-x9z1", "Approve", "notification")]
    row = audit.tail(1)[0]
    assert (row["agent"], row["device"], row["tool"], row["status"], row["confirmed"]) == ("device:phone1", "phone1", "phone.decision", "ok", True)
    assert json.loads(row["args_redacted"]) == {"askId": "ask-abc12-x9z1", "choice": "Approve", "via": "notification"}
    await ws.close(); await task


async def test_a_denial_and_an_expired_answer_are_audited_as_not_confirmed(env):
    gw, audit, neon, key, dev = env
    ws, task = await online(env)
    neon.reply = {"ok": True, "outcome": "denied"}
    ws.feed(ok_decision(choice="Deny", via="overlay"))
    assert (await frame(ws, "decision_result"))["outcome"] == "denied"
    assert audit.tail(1)[0]["confirmed"] is False
    neon.reply = {"ok": True, "outcome": "expired"}
    ws.feed(ok_decision())
    assert (await frame(ws, "decision_result"))["outcome"] == "expired"
    assert audit.tail(1)[0]["confirmed"] is False, "an Approve that arrived too late approved nothing"
    await ws.close(); await task


async def test_a_refusal_from_the_shell_is_reported_to_the_phone(env):
    gw, audit, neon, key, dev = env
    neon.exc = assist.NeonRefused(403, "this card has to be opened on the phone to approve it")
    ws, task = await online(env)
    ws.feed(ok_decision())
    r = await frame(ws, "decision_result")
    assert r["ok"] is False and "opened on the phone" in r["error"] and "outcome" not in r
    row = audit.tail(1)[0]
    assert (row["status"], row["confirmed"]) == ("refused_403", False)
    await ws.close(); await task


async def test_an_unreachable_shell_is_reported_to_the_phone(env):
    gw, audit, neon, key, dev = env
    neon.exc = assist.NeonUnavailable("ConnectError")
    ws, task = await online(env)
    ws.feed(ok_decision())
    r = await frame(ws, "decision_result")
    assert r["ok"] is False and r["error"] == "shell unavailable"
    assert audit.tail(1)[0]["status"] == "unavailable"
    await ws.close(); await task


async def test_a_malformed_decision_never_reaches_the_shell(env):
    gw, audit, neon, key, dev = env
    ws, task = await online(env)
    for over in ({"choice": "approve"}, {"via": "sms"}, {"askId": "x y"}):
        ws.feed(ok_decision(**over))
    await asyncio.sleep(0.1)
    assert neon.calls == [] and audit.count() == 0
    ws.feed(ok_decision())   # the link is still fine: a good one after the bad ones goes through
    assert (await frame(ws, "decision_result"))["ok"] is True
    assert neon.calls == [("ask-abc12-x9z1", "Approve", "notification")]
    await ws.close(); await task


async def test_decisions_in_flight_are_capped(env):
    gw, audit, neon, key, dev = env
    gate = asyncio.Event()

    async def slow(ask_id, choice, via):
        await gate.wait()
        return {"ok": True, "outcome": "denied"}

    neon.decide = slow
    ws, task = await online(env)
    for i in range(10):
        ws.feed(ok_decision(askId=f"ask-{i}", choice="Deny"))
    busy = [await frame(ws, "decision_result") for _ in range(2)]
    assert all(b["ok"] is False and b["error"] == "busy" for b in busy)
    gate.set()
    done = [await frame(ws, "decision_result") for _ in range(8)]
    assert all(d["ok"] for d in done)
    await ws.close(); await task


# ---------------------------------------------------------------- the real client: POST /phone/answer with the phone token

def client(tmp_path, handler):
    f = tmp_path / "tok"
    f.write_text("tok-1\n")
    return assist.NeonClient(url="http://shell.test", token_file=str(f)), httpx.MockTransport(handler)


def decide(c, transport):
    return asyncio.run(c.decide("ask-1", "Approve", "notification", transport=transport))


def test_neon_client_posts_the_decision_with_the_phone_token(tmp_path):
    seen = {}

    def handler(req):
        seen.update(url=str(req.url), auth=req.headers["authorization"], body=json.loads(req.content))
        return httpx.Response(200, json={"ok": True, "outcome": "done", "text": "Approved"})

    c, t = client(tmp_path, handler)
    assert decide(c, t)["outcome"] == "done"
    assert seen == {"url": "http://shell.test/phone/answer", "auth": "Bearer tok-1", "body": {"askId": "ask-1", "choice": "Approve", "via": "notification"}}


def test_neon_client_decision_errors(tmp_path):
    c, t = client(tmp_path, lambda req: httpx.Response(403, json={"error": "this card has to be opened on the phone to approve it"}))
    with pytest.raises(assist.NeonRefused) as e:
        decide(c, t)
    assert e.value.status == 403 and "opened on the phone" in e.value.message

    c, t = client(tmp_path, lambda req: httpx.Response(502, text="<html>bad gateway</html>"))
    with pytest.raises(assist.NeonRefused) as e:
        decide(c, t)
    assert e.value.status == 502 and e.value.message == ""

    def boom(req):
        raise httpx.ConnectError("down")

    c, t = client(tmp_path, boom)
    with pytest.raises(assist.NeonUnavailable):
        decide(c, t)
    c2 = assist.NeonClient(url="http://shell.test", token_file=str(tmp_path / "missing"))
    with pytest.raises(assist.NeonUnavailable):
        decide(c2, t)
