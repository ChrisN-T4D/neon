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


def test_9_index_lists_notes_without_their_text(server):
    base, _ = server
    cur = "curator-token-1234567890"
    mcp(base, "mcp-token-1234567890", "memory_propose", {"scope": "project:site", "title": "Index check", "body": "Secretly long body text.", "agent": "test", "kind": "fact"})
    pid = [r["id"] for r in curator(base, cur, "list", {})[1]["pending"] if r["title"] == "Index check"][0]
    curator(base, cur, "approve", {"id": pid})
    status, out = curator(base, cur, "index", {})
    assert status == 200
    rows = {r["title"]: r for r in out["notes"]}
    assert rows["Index check"]["scope"] == "project:site" and rows["Index check"]["path"] == "site/index-check.md"
    assert rows["Index check"]["tier0"] is False and rows["Index check"]["status"] == "active"
    assert "body" not in rows["Index check"] and "Secretly" not in json.dumps(out)
    assert not any(r["path"].lower() == "readme.md" for r in out["notes"])
    status, _ = curator(base, "wrong-token", "index", {})
    assert status == 401


def test_10_a_note_can_be_replaced_in_place(server):
    base, v = server
    cur = "curator-token-1234567890"
    def propose(body, **extra):
        res = mcp(base, "mcp-token-1234567890", "memory_propose", {"scope": "global", "title": "Replace me", "body": body, "agent": "test", "kind": "fact", **extra})
        assert res["isError"] is False, res
        return res["content"][0]["text"].split()[1].rstrip(";")
    first = propose("The first version.")
    assert curator(base, cur, "approve", {"id": first})[0] == 200
    again = propose("A second version with the same title.")
    status, out = curator(base, cur, "approve", {"id": again})
    assert status == 400 and "exists" in out["error"]   # without supersedes a clash is still refused
    newer = propose("The second version, replacing the first.", supersedes="_global/replace-me.md")
    status, out = curator(base, cur, "approve", {"id": newer})
    assert status == 200, out
    text = open(os.path.join(v, "_global", "replace-me.md")).read()
    assert "The second version, replacing the first." in text and "The first version." not in text
    assert "The first version." in open(os.path.join(v, ".archive", "_global", "replace-me.md")).read()   # the old one is archived, not lost


def test_11_wing_and_room_carried_through_propose_and_approve(server):
    base, v = server
    cur = "curator-token-1234567890"
    res = mcp(base, "mcp-token-1234567890", "memory_propose", {
        "scope": "project:neon", "title": "Palace labeled note", "body": "Recall scopes to vault.",
        "agent": "neon-distill", "kind": "decision", "wing": "neon", "room": "memory",
    })
    assert res["isError"] is False, res
    pid = res["content"][0]["text"].split()[1].rstrip(";")
    status, listing = curator(base, cur, "list", {})
    assert status == 200
    row = next(r for r in listing["pending"] if r["id"] == pid)
    assert row["wing"] == "neon" and row["room"] == "memory"

    status, approved = curator(base, cur, "approve", {"id": pid})
    assert status == 200, approved
    text = open(os.path.join(v, "neon", "palace-labeled-note.md")).read()
    assert "wing: neon\n" in text and "room: memory\n" in text

    status, idx = curator(base, cur, "index", {})
    assert status == 200
    note = next(r for r in idx["notes"] if r["title"] == "Palace labeled note")
    assert note["wing"] == "neon" and note["room"] == "memory"

    bad = mcp(base, "mcp-token-1234567890", "memory_propose", {
        "scope": "global", "title": "Bad wing", "body": "Nope.", "agent": "test", "wing": "../oops",
    })
    assert bad["isError"] is True


def test_12_palace_and_archive_read_endpoints(server):
    base, v = server
    cur = "curator-token-1234567890"
    os.makedirs(os.path.join(v, "_palace", "neon"), exist_ok=True)
    with open(os.path.join(v, "_palace", "neon", "memory.md"), "w") as f:
        f.write("# Neon / Memory and chats\n\nHow chats are archived and recalled.\n\n## Fact\n- note\n")
    status, pal = curator(base, cur, "palace", {})
    assert status == 200
    assert pal["wings"] == ["neon"]
    assert pal["rooms"] == ["memory"]
    assert pal["by_wing"]["neon"][0]["summary"] == "How chats are archived and recalled."

    status, archs = curator(base, cur, "archives", {})
    assert status == 200
    assert any(a["name"] == "2026-11-20-seg-abc" for a in archs["archives"])
    status, doc = curator(base, cur, "archive-read", {"name": "2026-11-20-seg-abc"})
    assert status == 200 and "# hello" in doc["text"]
    status, _ = curator(base, cur, "archive-read", {"name": "../secret"})
    assert status == 400


CUR = "curator-token-1234567890"


def git_out(v, *args):
    return subprocess.run(["git", "-C", v, *args], capture_output=True, text=True, check=True).stdout


def note(**extra):
    return {"scope": "project:neon", "title": "Filed directly", "body": "The distill files its own notes.",
            "agent": "neon-distill", "kind": "decision", **extra}


def test_13_file_goes_straight_into_the_vault(server):
    base, v = server
    before = len(curator(base, CUR, "list", {})[1]["pending"])
    status, out = curator(base, CUR, "file", note(wing="neon", room="memory", sources="_chat-archive/2026-11-20-seg-abc.md"))
    assert status == 200 and out == {"filed": True, "path": "neon/_filed/filed-directly.md"}, out
    text = open(os.path.join(v, "neon", "_filed", "filed-directly.md")).read()
    for line in ("status: active", "proposed_by: neon-distill", "approved_on: ", "wing: neon", "room: memory"):
        assert line in text
    assert "memory: file Filed directly" in git_out(v, "log", "--oneline", "-1")
    assert git_out(v, "status", "--porcelain", "--", "neon") == ""
    assert len(curator(base, CUR, "list", {})[1]["pending"]) == before

    status, out = curator(base, CUR, "file", note(body="A different body."))
    assert status == 200 and out["filed"] is False and "refused" not in out
    assert "A different body." not in open(os.path.join(v, "neon", "_filed", "filed-directly.md")).read()


def test_14_file_runs_the_same_checks_and_only_adds(server):
    base, v = server
    head = git_out(v, "rev-parse", "HEAD")
    for bad in (note(title="Leak", body="password: abcdefgh12345678"), note(title="Grades", scope="project:grades"),
                note(title="Climb", scope="project:../../etc"), note(title="Hidden", scope="project:.inbox"),
                note(title="Reserved", scope="project:_global"), note(title="Kind", kind="gossip"), note(title="Long", body="x" * 8001)):
        status, out = curator(base, CUR, "file", bad)
        assert status == 200 and out["filed"] is False and out["refused"], (bad["title"], out)
    assert git_out(v, "rev-parse", "HEAD") == head

    status, out = curator(base, CUR, "file", note(title="Adds only\ntier0: true", supersedes="neon/_filed/filed-directly.md", tier0=True))
    assert status == 200 and out["filed"] is True, out
    text = open(os.path.join(v, out["path"])).read()
    assert "\ntier0:" not in text and "supersedes:" not in text
    assert os.path.exists(os.path.join(v, "neon", "_filed", "filed-directly.md"))
    assert out["path"] == "neon/_filed/adds-only-tier0-true.md"
    assert any(r["path"] == out["path"] for r in curator(base, CUR, "index", {})[1]["notes"])  # still counted for duplicates

    status, _ = curator(base, "mcp-token-1234567890", "file", note(title="Not the curator"))
    assert status == 401
    status, _ = curator(base, "mcp-token-1234567890", "file-all", {})
    assert status == 401


def test_15_file_all_keeps_every_waiting_note_in_one_commit(server):
    base, v = server
    def propose(title, **extra):
        res = mcp(base, "mcp-token-1234567890", "memory_propose", {"scope": "global", "title": title, "body": f"About {title}.", "agent": "test", **extra})
        assert res["isError"] is False, res
    propose("Keep me one")
    propose("Keep me two", scope="project:site", wing="neon", room="memory")
    propose("Replace me", supersedes="_global/replace-me.md")
    propose("Filed directly", scope="project:neon")  # a note already sits at that path
    commits = int(git_out(v, "rev-list", "--count", "HEAD"))

    status, out = curator(base, CUR, "file-all", {})
    assert status == 200, out
    assert out["kept"] == 3 and out["pending"] == 1, out
    assert len(out["left"]) == 1 and "exists" in out["left"][0]["reason"]
    assert int(git_out(v, "rev-list", "--count", "HEAD")) == commits + 1
    assert git_out(v, "status", "--porcelain", "--", "_global", "site", ".archive") == ""
    assert os.path.exists(os.path.join(v, "site", "keep-me-two.md"))
    assert "About Replace me." in open(os.path.join(v, "_global", "replace-me.md")).read()

    status, out = curator(base, CUR, "file-all", {})  # nothing fits: no empty commit
    assert status == 200 and out["kept"] == 0 and out["pending"] == 1
    assert int(git_out(v, "rev-list", "--count", "HEAD")) == commits + 1
    curator(base, CUR, "reject", {"id": out["left"][0]["id"], "reason": "test cleanup"})


def test_16_a_filed_note_and_a_reviewed_one_never_share_a_name(server):
    base, v = server
    def propose(title, **extra):
        res = mcp(base, "mcp-token-1234567890", "memory_propose", {"scope": "project:pair", "title": title, "body": f"About {title}.", "agent": "test", **extra})
        assert res["isError"] is False, res
        return [p["id"] for p in curator(base, CUR, "list", {})[1]["pending"] if p["title"] == title][-1]

    pid = propose("Reviewed first")
    curator(base, CUR, "approve", {"id": pid})
    status, out = curator(base, CUR, "file", note(title="Reviewed first", scope="project:pair"))
    assert status == 200 and out == {"filed": False, "path": "pair/reviewed-first.md"}, out
    assert not os.path.exists(os.path.join(v, "pair", "_filed", "reviewed-first.md"))

    status, out = curator(base, CUR, "file", note(title="Filed first", scope="project:pair"))
    assert out == {"filed": True, "path": "pair/_filed/filed-first.md"}, out
    pid = propose("Filed first")
    status, out = curator(base, CUR, "approve", {"id": pid})
    assert status != 200 and "exists" in str(out), (status, out)
    curator(base, CUR, "reject", {"id": pid, "reason": "test cleanup"})

    pid = propose("Filed first", supersedes="pair/_filed/filed-first.md")  # a reviewed rewrite joins the reviewed notes
    status, out = curator(base, CUR, "approve", {"id": pid})
    assert status == 200, out
    assert os.path.exists(os.path.join(v, "pair", "filed-first.md"))
    assert not os.path.exists(os.path.join(v, "pair", "_filed", "filed-first.md"))
