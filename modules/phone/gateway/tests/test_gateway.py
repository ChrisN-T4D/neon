import asyncio
import base64
import json
from pathlib import Path

import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec

from phone_gateway.audit import AuditLog
from phone_gateway.auth import AuthError, DeviceStore
from phone_gateway.gateway import Gateway, PairLimiter
from phone_gateway.policy import Policy, hash_token, load_tools

TOOLS = Path(__file__).resolve().parent.parent / "tools.yaml"


class Closed(Exception):
    pass


class FakeWS:
    """Server-side socket as the gateway sees it. `feed` = frames from the phone, `sent` = frames to the phone."""

    def __init__(self):
        self.inbox: asyncio.Queue = asyncio.Queue()
        self.sent: asyncio.Queue = asyncio.Queue()
        self.close_code = None

    async def accept(self): pass
    async def send_text(self, t):
        if self.close_code is not None:
            raise Closed()
        await self.sent.put(json.loads(t))
    async def receive_text(self):
        item = await self.inbox.get()
        if item is Closed:
            raise Closed()
        return item
    async def close(self, code=1000):
        self.close_code = code
        await self.inbox.put(Closed)

    def feed(self, obj): self.inbox.put_nowait(obj if isinstance(obj, str) else json.dumps(obj))


def pem(key):
    return key.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()


def sign(key, nonce, device_id):
    return base64.b64encode(key.sign(base64.b64decode(nonce) + device_id.encode(), ec.ECDSA(hashes.SHA256()))).decode()


@pytest.fixture
def env(tmp_path):
    store = DeviceStore(tmp_path / "d.db")
    policy = Policy(load_tools(TOOLS), {"claude": {"token_sha256": hash_token("t"), "tools": ["*"]},
                                         "neon": {"token_sha256": hash_token("n"), "tools": ["phone_notify"]}},
                    tmp_path / "lock", enabled_milestones=("M1", "M3"))
    audit = AuditLog(tmp_path / "a.db")
    gw = Gateway(store, policy, audit)
    key = ec.generate_private_key(ec.SECP256R1())
    dev = store.complete_pairing(store.create_pairing("phone1"), "phone1", pem(key))
    return gw, store, audit, key, dev


async def connect(gw, key, dev, sig_key=None, device_id=None):
    ws = FakeWS()
    task = asyncio.create_task(gw.handle_device(ws))
    challenge = await asyncio.wait_for(ws.sent.get(), 2)
    assert challenge["type"] == "challenge"
    did = device_id or dev.device_id
    ws.feed({"v": 1, "type": "hello", "device_id": did, "app_version": "0.1", "capabilities": ["phone.torch"],
             "sig": sign(sig_key or key, challenge["nonce"], did)})
    return ws, task


async def phone_answers(ws, responder):
    """Background fake phone: answer each call with responder(call) -> result dict."""
    async def loop():
        while True:
            m = await ws.sent.get()
            if m["type"] == "call":
                ws.feed({"v": 1, "type": "result", "id": m["id"], **responder(m)})
    return asyncio.create_task(loop())


async def wait_connected(gw, n=1):
    for _ in range(100):
        if len(gw.conns) == n:
            return
        await asyncio.sleep(0.01)
    raise AssertionError("device did not register")


async def test_auto_call_roundtrip_and_audit(env):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    answer = await phone_answers(ws, lambda c: {"ok": True, "data": {"state": c["args"]["state"]}})
    res = await gw.call_tool("claude", "phone.torch", {"state": "on"})
    assert res == {"ok": True, "data": {"state": "on"}}
    row = audit.tail(1)[0]
    assert (row["agent"], row["tool"], row["status"], row["confirmed"], row["device"]) == ("claude", "phone.torch", "ok", None, "phone1")
    answer.cancel(); await ws.close(); await task


async def test_confirm_tier_approved_and_declined(env):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    seen = {}
    def responder(c):
        seen.update(c)
        return {"ok": True, "data": {"text": "x"}} if c["args"].get("limit") == 1 else {"ok": False, "error": {"code": "denied", "message": "user said no"}}
    answer = await phone_answers(ws, responder)
    ok = await gw.call_tool("claude", "phone.read_notifications", {"limit": 1})
    assert ok["ok"] and seen["tier"] == "confirm" and seen["deadline_ms"] == 60000 and seen["agent"] == "claude"
    no = await gw.call_tool("claude", "phone.read_notifications", {"limit": 2})
    assert no["error"]["code"] == "denied"
    rows = audit.tail(2)
    assert [r["confirmed"] for r in rows] == [False, True]
    answer.cancel(); await ws.close(); await task


async def test_policy_denials_never_reach_the_phone(env):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    r1 = await gw.call_tool("neon", "phone.ring", {})                      # not in neon's allowlist
    r2 = await gw.call_tool("claude", "phone.ring", {"seconds": 999})      # schema violation
    r3 = await gw.call_tool("claude", "phone.launch_app", {"package": "com.x8bit.bitwarden"})
    assert [r["error"]["code"] for r in (r1, r2, r3)] == ["denied", "bad_args", "denied"]
    def no_calls():
        sent = []
        while not ws.sent.empty():
            sent.append(ws.sent.get_nowait())
        return [m for m in sent if m["type"] == "call"] == []
    assert no_calls()  # only the `ready` frame may have been sent
    gw.policy.lock()
    assert (await gw.call_tool("claude", "phone.torch", {"state": "on"}))["error"]["code"] == "locked"
    assert no_calls()
    await ws.close(); await task


async def test_offline_and_timeout(env):
    gw, store, audit, key, dev = env
    r = await gw.call_tool("claude", "phone.torch", {"state": "on"})
    assert r["error"]["code"] == "offline"
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    import phone_gateway.gateway as g
    g.AUTO_DEADLINE_MS = 50                                                 # phone never answers
    r = await gw.call_tool("claude", "phone.torch", {"state": "on"})
    assert r["error"]["code"] == "timeout"
    g.AUTO_DEADLINE_MS = 15_000
    await ws.close(); await task


async def test_disconnect_fails_pending_calls(env):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    call = asyncio.create_task(gw.call_tool("claude", "phone.torch", {"state": "on"}))
    await asyncio.wait_for(ws.sent.get(), 2)                                # call delivered
    await ws.close()
    res = await asyncio.wait_for(call, 3)
    assert res["error"]["code"] == "offline"
    await task


async def test_bad_signature_and_revoked_device_rejected(env):
    gw, store, audit, key, dev = env
    attacker = ec.generate_private_key(ec.SECP256R1())
    ws, task = await connect(gw, key, dev, sig_key=attacker)
    await task
    assert ws.close_code == 4401 and not gw.conns
    store.revoke("phone1")
    ws, task = await connect(gw, key, dev)
    await task
    assert ws.close_code == 4401 and not gw.conns


async def test_unsupported_version_and_garbage_before_hello(env):
    gw, store, audit, key, dev = env
    ws = FakeWS(); task = asyncio.create_task(gw.handle_device(ws)); await ws.sent.get()
    ws.feed({"v": 2, "type": "hello"}); await task
    assert ws.close_code == 4426
    ws = FakeWS(); task = asyncio.create_task(gw.handle_device(ws)); await ws.sent.get()
    ws.feed("not json"); await task
    assert ws.close_code == 4400


async def test_newer_connection_replaces_older(env):
    gw, store, audit, key, dev = env
    ws1, t1 = await connect(gw, key, dev); await wait_connected(gw)
    ws2, t2 = await connect(gw, key, dev)
    await asyncio.wait_for(t1, 2)                                           # old socket closed with bye
    assert ws1.close_code == 1000
    for _ in range(100):
        if gw.conns.get(dev.device_id) and gw.conns[dev.device_id].ws is ws2:
            break
        await asyncio.sleep(0.01)
    assert gw.conns[dev.device_id].ws is ws2
    await ws2.close(); await t2


async def test_oversized_and_garbage_frames_dont_kill_session_until_limit(env):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev); await wait_connected(gw)
    for _ in range(4):
        ws.feed("garbage")
    ws.feed({"v": 1, "type": "event", "name": "battery", "payload": {"percent": 50}, "ts": 1})
    await asyncio.sleep(0.05)
    assert gw.conns[dev.device_id].last_battery == {"percent": 50}
    ws.feed("garbage")                                                       # 5th bad frame
    await asyncio.wait_for(task, 2)
    assert ws.close_code == 4400


def test_pairing_bruteforce_is_limited(env):
    gw, store, audit, key, dev = env
    now = [0.0]
    gw.pair_limiter = PairLimiter(clock=lambda: now[0])
    for _ in range(5):
        with pytest.raises(AuthError):
            gw.pair("1.2.3.4", "00000000", "x", pem(key))
    with pytest.raises(AuthError, match="too many"):
        gw.pair("1.2.3.4", store.create_pairing("legit"), "x", pem(key))     # even a right code is refused while limited
    code = store.create_pairing("other")
    assert gw.pair("5.6.7.8", code, "other", pem(key)).name == "other"       # other source unaffected
    now[0] = 61
    assert gw.pair("1.2.3.4", store.create_pairing("later"), "later", pem(key)).name == "later"


async def test_ready_is_sent_after_a_valid_hello(env):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev)
    ready = await asyncio.wait_for(ws.sent.get(), 2)
    assert ready["type"] == "ready" and ready["v"] == 1 and isinstance(ready["t"], int)
    await ws.close(); await task


# ---- keep-alive / dead-link detection (half-open sockets never error by themselves)

@pytest.fixture
def fast_keepalive(monkeypatch):
    import phone_gateway.gateway as g
    monkeypatch.setattr(g, "PING_EVERY_S", 0.02)
    monkeypatch.setattr(g, "DEAD_AFTER_S", 0.15)
    monkeypatch.setattr(g, "CLOSE_TIMEOUT_S", 0.1)


class BlackholeWS(FakeWS):
    """Half-open peer: receive blocks forever, close hangs, and (optionally) sends fail once the link is 'dead'."""

    def __init__(self):
        super().__init__()
        self.fail_sends = False
        self.served = 0

    async def send_text(self, t):
        if self.fail_sends:
            raise Closed()
        await super().send_text(t)

    async def receive_text(self):
        self.served += 1
        if self.served == 1:                                                # the hello; after that the peer is silent
            return await self.inbox.get()
        await asyncio.Event().wait()

    async def close(self, code=1000):
        self.close_code = code
        await asyncio.Event().wait()


async def test_silent_phone_is_marked_offline_promptly(env, fast_keepalive):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    await asyncio.wait_for(task, 2)                                         # nobody answers pings -> link dropped
    assert not gw.conns
    assert ws.close_code == 1011
    assert any(m["type"] == "ping" for m in list(ws.sent._queue))
    assert (await gw.call_tool("claude", "phone.torch", {"state": "on"}))["error"]["code"] == "offline"


async def test_pongs_keep_the_link_alive(env, fast_keepalive):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    for _ in range(15):                                                     # 0.3 s, twice DEAD_AFTER_S
        ws.feed({"v": 1, "type": "pong", "t": 1})
        await asyncio.sleep(0.02)
    assert len(gw.conns) == 1 and not task.done()
    await ws.close(); await task


async def test_failed_ping_send_does_not_leave_a_zombie(env, fast_keepalive):
    """Regression: the pinger used to die silently on a send error, leaving the receive loop blocked on a dead socket."""
    gw, store, audit, key, dev = env
    ws = BlackholeWS()
    task = asyncio.create_task(gw.handle_device(ws))
    challenge = await asyncio.wait_for(ws.sent.get(), 2)
    ws.feed({"v": 1, "type": "hello", "device_id": dev.device_id, "app_version": "0.1", "capabilities": [],
             "sig": sign(key, challenge["nonce"], dev.device_id)})
    await wait_connected(gw)
    ws.fail_sends = True                                                    # link dies; the phone never says goodbye
    await asyncio.wait_for(task, 2)
    assert not gw.conns
    r = await gw.call_tool("claude", "phone.torch", {"state": "on"})
    assert r["error"]["code"] == "offline"


async def test_send_failure_during_call_takes_the_device_offline(env):
    gw, store, audit, key, dev = env
    ws, task = await connect(gw, key, dev)
    await wait_connected(gw)
    ws.close_code = 1006                                                    # sends now raise, receive still blocks
    r = await gw.call_tool("claude", "phone.torch", {"state": "on"})
    assert r["error"]["code"] == "offline"
    assert not gw.conns
    await asyncio.wait_for(task, 2)                                         # handler woke up instead of hanging
