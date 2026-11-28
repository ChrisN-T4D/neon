"""Full stack over real sockets: uvicorn + websockets phone + MCP client with bearer tokens."""
import asyncio
import base64
import json
from pathlib import Path

import httpx2
import pytest
import uvicorn
import websockets
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from mcp.client.session import ClientSession
from mcp.client.streamable_http import streamable_http_client

from phone_gateway.app import create_app
from phone_gateway.audit import AuditLog
from phone_gateway.auth import DeviceStore
from phone_gateway.gateway import Gateway
from phone_gateway.policy import Policy, hash_token, load_tools

TOOLS = Path(__file__).resolve().parent.parent / "tools.yaml"


@pytest.fixture
async def server(tmp_path):
    store = DeviceStore(tmp_path / "d.db")
    policy = Policy(load_tools(TOOLS), {"claude": {"token_sha256": hash_token("tok-claude"), "tools": ["*"]},
                                         "neon": {"token_sha256": hash_token("tok-neon"), "tools": ["phone_notify", "phone_status"]}},
                    tmp_path / "lock")
    gw = Gateway(store, policy, AuditLog(tmp_path / "a.db"))
    app = create_app(gw, allowed_hosts=["127.0.0.1:*", "localhost:*"])
    cfg = uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning", ws_max_size=262144)
    srv = uvicorn.Server(cfg)
    task = asyncio.create_task(srv.serve())
    while not srv.started:
        await asyncio.sleep(0.02)
    port = srv.servers[0].sockets[0].getsockname()[1]
    yield gw, store, port
    srv.should_exit = True
    await task


def keypair():
    k = ec.generate_private_key(ec.SECP256R1())
    pem = k.public_key().public_bytes(serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return k, pem


async def fake_phone(port, key, device_id, handler):
    ws = await websockets.connect(f"ws://127.0.0.1:{port}/device")
    ch = json.loads(await ws.recv())
    sig = base64.b64encode(key.sign(base64.b64decode(ch["nonce"]) + device_id.encode(), ec.ECDSA(hashes.SHA256()))).decode()
    await ws.send(json.dumps({"v": 1, "type": "hello", "device_id": device_id, "app_version": "t", "capabilities": [], "sig": sig}))

    async def loop():
        try:
            async for raw in ws:
                m = json.loads(raw)
                if m["type"] == "call":
                    await ws.send(json.dumps({"v": 1, "type": "result", "id": m["id"], **handler(m)}))
                elif m["type"] == "ping":
                    await ws.send(json.dumps({"v": 1, "type": "pong", "t": m["t"]}))
        except websockets.ConnectionClosed:
            pass
    return ws, asyncio.create_task(loop())


def mcp_session(port, token):
    client = httpx2.AsyncClient(headers={"Authorization": f"Bearer {token}"})
    return streamable_http_client(f"http://127.0.0.1:{port}/mcp", http_client=client)


async def test_pair_then_mcp_call_reaches_phone(server):
    gw, store, port = server
    key, pem = keypair()
    code = store.create_pairing("s23")
    async with httpx2.AsyncClient() as h:
        r = await h.post(f"http://127.0.0.1:{port}/pair", json={"code": code, "device_name": "s23", "public_key_pem": pem})
        assert r.status_code == 200
        device_id = r.json()["device_id"]
        bad = await h.post(f"http://127.0.0.1:{port}/pair", json={"code": "00000000", "device_name": "x", "public_key_pem": pem})
        assert bad.status_code == 403 and "code" not in bad.text.lower()

    ws, phone = await fake_phone(port, key, device_id, lambda c: {"ok": True, "data": {"state": c["args"]["state"], "agent": c["agent"]}})
    for _ in range(100):
        if gw.conns:
            break
        await asyncio.sleep(0.02)

    async with mcp_session(port, "tok-claude") as (r, w, *_):
        async with ClientSession(r, w) as s:
            await s.initialize()
            names = {t.name for t in (await s.list_tools()).tools}
            assert {"phone_torch", "phone_ring", "phone_status"} <= names and "phone_send_sms" not in names  # M3 hidden
            res = await s.call_tool("phone_torch", {"state": "on"})
            assert not res.is_error and json.loads(res.content[0].text) == {"ok": True, "data": {"state": "on", "agent": "claude"}}
            res = await s.call_tool("phone_torch", {"state": "blink"})
            assert res.is_error and json.loads(res.content[0].text)["error"]["code"] == "bad_args"
            st = json.loads((await s.call_tool("phone_status", {})).content[0].text)
            assert st["data"][0]["device"] == "s23"
            assert st["gateway_version"] == _pyproject_version()  # Neon compares it with its own
    await ws.close(); phone.cancel()


async def test_agent_sees_only_its_allowlist(server):
    gw, store, port = server
    async with mcp_session(port, "tok-neon") as (r, w, *_):
        async with ClientSession(r, w) as s:
            await s.initialize()
            assert {t.name for t in (await s.list_tools()).tools} == {"phone_notify", "phone_status"}
            res = await s.call_tool("phone_ring", {})
            assert res.is_error and json.loads(res.content[0].text)["error"]["code"] == "denied"


async def test_mcp_rejects_missing_and_wrong_token(server):
    gw, store, port = server
    async with httpx2.AsyncClient() as h:
        for headers in ({}, {"Authorization": "Bearer nope"}, {"Authorization": "tok-claude"}):
            r = await h.post(f"http://127.0.0.1:{port}/mcp", headers=headers, json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
            assert r.status_code == 401, headers
        r = await h.post(f"http://127.0.0.1:{port}/mcp", headers={"Authorization": "Bearer tok-claude", "Host": "evil.example"},
                         json={"jsonrpc": "2.0", "id": 1, "method": "ping"})
        assert r.status_code in (400, 403, 421), r.status_code   # DNS-rebinding guard


async def test_pair_endpoint_rate_limits(server):
    gw, store, port = server
    _, pem = keypair()
    async with httpx2.AsyncClient() as h:
        codes = [(await h.post(f"http://127.0.0.1:{port}/pair", json={"code": f"{i:08d}", "device_name": "x", "public_key_pem": pem})).status_code for i in range(7)]
    assert codes[:5] == [403] * 5 and codes[5:] == [429, 429]


def _pyproject_version() -> str:
    import tomllib
    from pathlib import Path
    return tomllib.loads((Path(__file__).resolve().parent.parent / "pyproject.toml").read_text())["project"]["version"]
