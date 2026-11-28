"""Neon's phone module: pairing codes made by Neon through /admin/pair, and Neon registered as an agent from a token file."""
import asyncio
import json

import httpx
import pytest
import uvicorn

from phone_gateway import cli
from phone_gateway.app import create_app
from phone_gateway.audit import AuditLog
from phone_gateway.auth import DeviceStore
from phone_gateway.gateway import Gateway
from phone_gateway.policy import Policy, hash_token, load_tools
from tests.test_app_e2e import TOOLS


async def _serve(tmp_path, monkeypatch, admin: str | None):
    if admin is not None:
        f = tmp_path / "admin.token"; f.write_text(admin + "\n")
        monkeypatch.setenv("PHONE_GATEWAY_ADMIN_TOKEN_FILE", str(f))
    else:
        monkeypatch.delenv("PHONE_GATEWAY_ADMIN_TOKEN_FILE", raising=False)
    monkeypatch.setenv("PHONE_GATEWAY_PUBLIC_URL", "https://phone.example.test")
    monkeypatch.setenv("NEON_PUBLIC_URL", "https://neon.example.test")
    store = DeviceStore(tmp_path / "d.db")
    gw = Gateway(store, Policy(load_tools(TOOLS), {}, tmp_path / "lock"), AuditLog(tmp_path / "a.db"))
    srv = uvicorn.Server(uvicorn.Config(create_app(gw, ["127.0.0.1:*"]), host="127.0.0.1", port=0, log_level="warning"))
    task = asyncio.create_task(srv.serve())
    while not srv.started:
        await asyncio.sleep(0.02)
    return srv, task, srv.servers[0].sockets[0].getsockname()[1], store


async def test_admin_pair_needs_the_admin_token_and_returns_a_usable_code(tmp_path, monkeypatch):
    monkeypatch.setenv("PHONE_GATEWAY_FALLBACK_URLS", "http://192.168.1.20:11410, http://100.64.0.10:11410")
    srv, task, port, store = await _serve(tmp_path, monkeypatch, "admin-secret-token-123")
    try:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as c:
            assert (await c.post("/admin/pair", json={"name": "phone"})).status_code == 401
            assert (await c.post("/admin/pair", json={"name": "phone"}, headers={"Authorization": "Bearer wrong"})).status_code == 401
            h = {"Authorization": "Bearer admin-secret-token-123"}
            assert (await c.post("/admin/pair", json={"name": "Bad Name"}, headers=h)).status_code == 400
            assert (await c.post("/admin/pair", content=b"{oops", headers=h)).status_code == 400
            r = await c.post("/admin/pair", json={"name": "my-phone"}, headers=h)
            assert r.status_code == 200
            j = r.json()
            assert j["url"] == "https://phone.example.test" and j["neon_url"] == "https://neon.example.test" and j["name"] == "my-phone"
            assert j["fallback_urls"] == ["http://192.168.1.20:11410", "http://100.64.0.10:11410"]  # Neon hands every route to the app
            assert len(j["code"]) == 8 and j["code"].isdigit()
            assert str(j["code"]) not in (tmp_path / "d.db").read_bytes().decode("latin-1")  # only the code's hash is stored
    finally:
        srv.should_exit = True
        await task


async def test_admin_pair_does_not_exist_without_the_token_file(tmp_path, monkeypatch):
    srv, task, port, _ = await _serve(tmp_path, monkeypatch, None)
    try:
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as c:
            assert (await c.post("/admin/pair", json={"name": "p"}, headers={"Authorization": "Bearer x"})).status_code == 404
    finally:
        srv.should_exit = True
        await task


def test_neon_agent_is_registered_from_its_token_file_by_hash_only(tmp_path, monkeypatch):
    monkeypatch.setattr(cli, "CONFIG", tmp_path)
    tok = tmp_path / "neon.token"; tok.write_text("neon-token-abcdefghijklmnop\n")
    monkeypatch.setenv("PHONE_GATEWAY_NEON_TOKEN_FILE", str(tok))
    cli._ensure_neon_agent()
    agents = cli.load_agents()
    assert agents["neon"] == {"token_sha256": hash_token("neon-token-abcdefghijklmnop"), "tools": ["*", "phone_approval", "phone_approval_cancel"]}
    assert "neon-token-abcdefghijklmnop" not in (tmp_path / "agents.yaml").read_text()
    tok.write_text("a-new-token-0123456789\n"); cli._ensure_neon_agent()
    assert cli.load_agents()["neon"]["token_sha256"] == hash_token("a-new-token-0123456789")


async def test_pair_reply_tells_the_app_where_neon_is_and_the_backup_routes(tmp_path, monkeypatch):
    from tests.test_app_e2e import keypair
    monkeypatch.setenv("PHONE_GATEWAY_FALLBACK_URLS", "http://10.0.0.5:11410, https://phone.example.test")
    srv, task, port, store = await _serve(tmp_path, monkeypatch, None)
    try:
        _, pem = keypair()
        async with httpx.AsyncClient(base_url=f"http://127.0.0.1:{port}") as c:
            r = await c.post("/pair", json={"code": store.create_pairing("p"), "device_name": "p", "public_key_pem": pem})
            j = r.json()
            assert r.status_code == 200 and j["device_id"]
            assert j["neon_url"] == "https://neon.example.test"
            assert j["fallback_urls"] == ["http://10.0.0.5:11410", "https://phone.example.test"]
    finally:
        srv.should_exit = True
        await task
