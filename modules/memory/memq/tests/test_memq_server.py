import glob
import importlib
import json
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request

import pytest


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    vault = tmp_path_factory.mktemp("vault")
    os.makedirs(vault / "vault", exist_ok=True)
    v = str(vault / "vault")
    subprocess.run(["git", "init", "-q", v], check=True)
    subprocess.run(["git", "-C", v, "config", "user.email", "t@t"], check=True)
    subprocess.run(["git", "-C", v, "config", "user.name", "t"], check=True)

    mcp_tok = vault / "mcp.token"
    mcp_tok.write_text("mcp-token-1234567890")
    cur_tok = vault / "curator.token"
    cur_tok.write_text("curator-token-1234567890")

    os.environ["MEMQ_VAULT"] = v
    os.environ["MEMQ_TOKEN_FILE"] = str(mcp_tok)
    os.environ["MEMQ_CURATOR_TOKEN_FILE"] = str(cur_tok)
    os.environ["MEMQ_REINDEX"] = ""

    import memq
    import memq_mcp
    importlib.reload(memq)
    importlib.reload(memq_mcp)

    srv = memq_mcp.ThreadingHTTPServer(("127.0.0.1", 0), memq_mcp.H)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    time.sleep(0.1)
    yield f"http://127.0.0.1:{srv.server_address[1]}", v
    srv.shutdown()


def post(base, path, token, body):
    data = json.dumps(body).encode()
    req = urllib.request.Request(
        f"{base}{path}",
        data=data,
        headers={"content-type": "application/json", "authorization": f"Bearer {token}"},
    )
    try:
        resp = urllib.request.urlopen(req)
        return resp.status, json.loads(resp.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def mcp(base, token, name, args):
    body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}}
    status, resp = post(base, "/mcp", token, body)
    assert status == 200, resp
    return resp["result"]


def curator(base, token, op, body):
    return post(base, f"/curator/{op}", token, body)


def test_1_propose(server):
    base, _ = server
    res = mcp(base, "mcp-token-1234567890", "memory_propose", {
        "scope": "global", "title": "Backups run nightly", "body": "They run at 2am.",
        "agent": "test", "kind": "fact",
    })
    assert res["isError"] is False
    assert res["content"][0]["text"].startswith("proposed ")


def test_2_curator_list(server):
    base, _ = server
    status, resp = curator(base, "curator-token-1234567890", "list", {})
    assert status == 200
    assert len(resp["pending"]) == 1
    row = resp["pending"][0]
    assert row["title"] == "Backups run nightly"
    assert re.match(r"^\d{8}-\d{6}-", row["id"])


def test_3_auth(server):
    base, _ = server
    s1, _ = post(base, "/curator/list", "mcp-token-1234567890", {})
    assert s1 == 401
    s2, _ = post(base, "/mcp", "curator-token-1234567890", {"jsonrpc": "2.0", "id": 1, "method": "ping"})
    assert s2 == 401
    req = urllib.request.Request(f"{base}/curator/list", data=b"{}", headers={"content-type": "application/json"})
    try:
        urllib.request.urlopen(req)
        assert False
    except urllib.error.HTTPError as e:
        assert e.code == 401


def test_4_approve(server):
    base, vault = server
    status, resp = curator(base, "curator-token-1234567890", "list", {})
    pid = resp["pending"][0]["id"]
    s, r = curator(base, "curator-token-1234567890", "show", {"id": pid})
    assert s == 200
    assert "They run at 2am." in r["text"]
    s, r = curator(base, "curator-token-1234567890", "approve", {"id": pid})
    assert s == 200
    assert "approved" in r["text"]
    s, r = curator(base, "curator-token-1234567890", "list", {})
    assert r["pending"] == []
    files = glob.glob(os.path.join(vault, "_global", "*.md"))  # memq keeps global notes in _global/
    assert len(files) >= 1
    out = subprocess.run(["git", "-C", vault, "log", "--oneline"], capture_output=True, text=True).stdout
    assert "memory: approve Backups run nightly" in out  # proposals are not committed; the approval is


def test_5_reject(server):
    base, _ = server
    res = mcp(base, "mcp-token-1234567890", "memory_propose", {
        "scope": "global", "title": "Temp note", "body": "Will be rejected.",
        "agent": "test", "kind": "fact",
    })
    pid = res["content"][0]["text"].split(" ")[1].rstrip(";")  # "proposed <id>; waiting for ..."
    s, r = curator(base, "curator-token-1234567890", "reject", {"id": pid, "reason": "duplicate"})
    assert s == 200
    s, r = curator(base, "curator-token-1234567890", "list", {})
    assert r["pending"] == []


def test_6_bad_ids(server):
    base, _ = server
    s1, _ = curator(base, "curator-token-1234567890", "show", {"id": "../etc/passwd"})
    assert s1 == 400
    s2, _ = curator(base, "curator-token-1234567890", "approve", {"id": "x"})
    assert s2 == 400


def test_7_archive(server):
    base, vault = server
    s, r = curator(base, "curator-token-1234567890", "archive", {"name": "2026-11-20-seg-abc", "text": "# hello"})
    assert s == 200
    path = os.path.join(vault, "_chat-archive", "2026-11-20-seg-abc.md")
    assert os.path.exists(path)
    with open(path) as f:
        assert "# hello" in f.read()
    s2, _ = curator(base, "curator-token-1234567890", "archive", {"name": "../x", "text": "hi"})
    assert s2 == 400


def test_8_status(server):
    base, _ = server
    s, r = curator(base, "curator-token-1234567890", "status", {})
    assert s == 200
    assert r["pending"] == 0
    assert r["notes"] >= 1
