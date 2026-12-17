#!/usr/bin/env python3
"""MCP server (streamable HTTP, JSON responses) exposing the memq write path to agents.

Agents can only propose and list pending proposals. Approve, reject, supersede and filing without review need the
curator token (or the curator CLI).
Env: MEMQ_VAULT, MEMQ_TOKEN_FILE (bearer token, one line), MEMQ_PORT (default 8951), MEMQ_HOST (default 0.0.0.0).
"""
import contextlib, hmac, io, json, os, re, sys, threading
from argparse import Namespace
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import memq

TOKEN = open(os.path.expanduser(os.environ.get("MEMQ_TOKEN_FILE", "~/memq/token"))).read().strip()
# The curator's token (Neon's server only, never an engine): review and decide proposals, write chat archives, make snapshots.
# Without the file the curator routes do not exist and this server is the propose-only MCP it always was.
_cf = os.environ.get("MEMQ_CURATOR_TOKEN_FILE", "")
CURATOR = open(_cf).read().strip() if _cf and os.path.exists(_cf) else ""
LOCK = threading.Lock()  # one vault writer at a time (requests arrive on threads; every change is a git commit)
PID = re.compile(r"^\d{8}-\d{6}-[a-z0-9-]{1,60}$")
ARCHIVE_NAME = re.compile(r"^\d{4}-\d{2}-\d{2}-[A-Za-z0-9-]{1,80}$")

MAX_BODY, MAX_PENDING = 8000, 200
SERVER = {"name": "lab-memory-propose", "version": "1.0"}

PROPOSE = {
    "name": "memory_propose",
    "description": "Propose a durable fact, rule, procedure, pointer, decision or constraint for the lab memory vault. "
                   "It goes to a review inbox; a human curator approves it. Never include secrets (store a pointer to "
                   "where they live). Never include student or roster data. If it replaces an existing note, pass "
                   "`supersedes` with that note's vault-relative path.",
    "inputSchema": {"type": "object", "required": ["scope", "title", "body", "agent"], "properties": {
        "scope": {"type": "string", "description": "global, profile:<name> (an area of work, like code or home) or project:<name>"},
        "title": {"type": "string"}, "body": {"type": "string", "description": "Markdown, under 8000 chars. State the fact and why it matters."},
        "agent": {"type": "string", "description": "Who is proposing, e.g. claude-code, codex, opencode"},
        "kind": {"type": "string", "enum": sorted(memq.KINDS)},
        "supersedes": {"type": "string"}, "sources": {"type": "string", "description": "comma-separated pointers (paths, URLs)"},
        "stale_after": {"type": "string", "description": "YYYY-MM-DD after which the fact should be re-checked"},
        "tier0": {"type": "boolean", "description": "true only for facts every session needs; needs summary"},
        "summary": {"type": "string", "description": "one line, required with tier0"},
        "wing": {"type": "string", "description": "optional memory palace wing slug (e.g. neon, lab, home, rental, side, teaching, writing, about-you)"},
        "room": {"type": "string", "description": "optional memory palace room slug from _palace/ (reuse an existing room name; omit if none fits)"}}}}
PENDING = {"name": "memory_pending", "description": "List proposals awaiting review (id, scope, title). Use it to avoid proposing duplicates.",
           "inputSchema": {"type": "object", "properties": {}}}


def call(name, args):
    if name == "memory_pending":
        rows = []
        for pid in memq.inbox():
            m, _ = memq.read(f"{memq.INBOX}/{pid}.md")
            rows.append(f"{pid}  [{m.get('scope')}] {m.get('title')}")
        return "\n".join(rows) or "inbox empty"
    if name == "memory_propose":
        if len(args.get("body", "")) > MAX_BODY:
            raise memq.MemqError(f"body over {MAX_BODY} chars; split it into several notes")
        if len(memq.inbox()) >= MAX_PENDING:
            raise memq.MemqError("inbox is full; ask the curator to review first")
        keys = ("scope", "title", "agent", "body", "kind", "supersedes", "sources", "stale_after", "tier0", "summary", "wing", "room")
        with LOCK:
            pid = memq.propose_note(**{k: args[k] for k in keys if k in args})
        return f"proposed {pid}; waiting for curator approval"
    raise memq.MemqError(f"unknown tool {name}")


def handle(req):
    m, rid = req.get("method"), req.get("id")
    if rid is None:
        return None  # notification
    if m == "initialize":
        return {"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": req.get("params", {}).get("protocolVersion", "2025-03-26"),
                "capabilities": {"tools": {}}, "serverInfo": SERVER}}
    if m == "tools/list":
        return {"jsonrpc": "2.0", "id": rid, "result": {"tools": [PROPOSE, PENDING]}}
    if m == "tools/call":
        p = req.get("params", {})
        try:
            text, err = call(p.get("name"), p.get("arguments") or {}), False
        except memq.MemqError as e:
            text, err = str(e), True
        return {"jsonrpc": "2.0", "id": rid, "result": {"content": [{"type": "text", "text": text}], "isError": err}}
    if m == "ping":
        return {"jsonrpc": "2.0", "id": rid, "result": {}}
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "method not found"}}


def run_cmd(fn, **kw):
    """Run one memq command as the CLI would and return what it printed. Its errors (sys.exit with a message) become MemqError."""
    out = io.StringIO()
    try:
        with LOCK, contextlib.redirect_stdout(out):
            fn(Namespace(**kw))
    except SystemExit as e:
        raise memq.MemqError(str(e.code) if e.code not in (None, 0) else "failed")
    return out.getvalue().strip()


def curator(op, b):
    if op == "list":
        rows = []
        for pid in memq.inbox():
            m, body = memq.read(f"{memq.INBOX}/{pid}.md")
            rows.append({"id": pid, "scope": m.get("scope"), "title": m.get("title"), "agent": m.get("proposed_by") or m.get("agent"), "kind": m.get("kind"),
                         "wing": m.get("wing"), "room": m.get("room"),
                         "proposed": m.get("proposed_on") or m.get("created"), "supersedes": m.get("supersedes"), "tier0": m.get("tier0") is True})
        return {"pending": rows}
    if op == "file":  # straight into the vault without review, for Neon's distill job. Adds only, never replaces.
        keys = ("scope", "title", "agent", "body", "kind", "sources", "stale_after", "summary", "wing", "room")
        try:
            if len(str(b.get("body", ""))) > MAX_BODY:
                raise memq.MemqError(f"body over {MAX_BODY} chars; split it into several notes")
            with LOCK:
                path, written = memq.file_note(**{k: b[k] for k in keys if k in b})
        except memq.MemqError as e:
            return {"filed": False, "refused": str(e)}  # about this one note: the caller drops it and carries on
        return {"filed": written, "path": path}
    if op == "file-all":  # "Keep all"
        with LOCK:
            out = memq.keep_all()
            return {**out, "pending": len(memq.inbox())}
    if op in ("show", "approve", "reject"):
        pid = str(b.get("id", ""))
        if not PID.match(pid):
            raise memq.MemqError("not a proposal id")
        if op == "show":
            return {"text": run_cmd(memq.cmd_show, id=pid)[:20000]}
        if op == "approve":
            return {"text": run_cmd(memq.cmd_approve, id=pid, path=None)}
        reason = str(b.get("reason", ""))[:200]
        return {"text": run_cmd(memq.cmd_reject, id=pid, reason=reason)}
    if op == "archive":  # a chat segment exported by Neon (already filtered to normal-class events), kept for search
        name, text = str(b.get("name", "")), b.get("text")
        if not ARCHIVE_NAME.match(name) or not isinstance(text, str) or len(text) > 2_000_000:
            raise memq.MemqError("archive needs a name like 2026-11-20-seg-abc and markdown text under 2 MB")
        rel = f"_chat-archive/{name}.md"
        with LOCK:
            os.makedirs(os.path.join(memq.VAULT, "_chat-archive"), exist_ok=True)
            with open(os.path.join(memq.VAULT, rel), "w", encoding="utf-8") as f:
                f.write(text)
            memq.commit(f"chat archive: {name}", rel)
        return {"written": rel}
    if op == "snapshot":
        prof, proj = str(b.get("profile", "code")), b.get("project")
        if not re.match(r"^[a-z0-9-]{1,40}$", prof) or (proj is not None and not re.match(r"^[A-Za-z0-9._-]{1,80}$", str(proj))):
            raise memq.MemqError("bad profile or project")
        return {"text": run_cmd(memq.cmd_snapshot, profile=prof, project=proj, budget=int(b.get("budget", 4000)))}
    if op == "index":  # what is in the vault: one row per note (never the text), for Neon to show the structure and to avoid filing duplicates
        rows = []
        for rel, _ in memq.notes():
            if rel.startswith("_chat-archive/") or "/" not in rel and rel.lower() == "readme.md":
                continue
            m, _b = memq.read(rel)
            rows.append({"path": rel, "title": m.get("title") or os.path.splitext(os.path.basename(rel))[0], "scope": m.get("scope"),
                         "kind": m.get("kind"), "status": m.get("status"), "wing": m.get("wing"), "room": m.get("room"), "tier0": m.get("tier0") is True})
            if len(rows) >= 5000:
                break
        return {"notes": rows}
    if op == "palace":
        return memq.palace_taxonomy()
    if op == "archives":
        adir = os.path.join(memq.VAULT, "_chat-archive")
        items = []
        if os.path.isdir(adir):
            for fname in sorted(os.listdir(adir)):
                if not fname.endswith(".md"):
                    continue
                name = fname[:-3]
                if not ARCHIVE_NAME.match(name):
                    continue
                p = os.path.join(adir, fname)
                try:
                    st = os.stat(p)
                except OSError:
                    continue
                items.append({"name": name, "bytes": st.st_size, "mtime": int(st.st_mtime * 1000)})
        return {"archives": items}
    if op == "archive-read":
        name = str(b.get("name", ""))
        if not ARCHIVE_NAME.match(name):
            raise memq.MemqError("bad archive name")
        p = os.path.join(memq.VAULT, "_chat-archive", f"{name}.md")
        if not os.path.isfile(p):
            raise memq.MemqError(f"no such archive: {name}")
        with open(p, encoding="utf-8", errors="replace") as f:
            text = f.read(2_000_000)
        return {"name": name, "text": text}
    if op == "status":
        return {"pending": len(memq.inbox()), "notes": sum(1 for _ in memq.notes())}
    raise memq.MemqError(f"unknown curator operation {op}")


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, obj=None):
        data = json.dumps(obj).encode() if obj is not None else b""
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        auth = self.headers.get("authorization", "")
        if self.path.startswith("/curator/"):
            if not CURATOR or not hmac.compare_digest(auth.encode(), f"Bearer {CURATOR}".encode()):
                return self.send(404 if not CURATOR else 401, {"error": "not found" if not CURATOR else "unauthorized"})
            n = int(self.headers.get("content-length", 0))
            if n > 2_100_000:
                return self.send(413, {"error": "too large"})
            try:
                body = json.loads(self.rfile.read(n) or b"{}")
                return self.send(200, curator(self.path[len("/curator/"):].rstrip("/"), body if isinstance(body, dict) else {}))
            except memq.MemqError as e:
                return self.send(400, {"error": str(e)})
            except (ValueError, KeyError, TypeError) as e:
                return self.send(400, {"error": f"bad request: {e}"})
        if not hmac.compare_digest(auth.encode(), f"Bearer {TOKEN}".encode()):
            return self.send(401, {"error": "unauthorized"})
        if self.path.rstrip("/") != "/mcp":
            return self.send(404, {"error": "not found"})
        n = int(self.headers.get("content-length", 0))
        if n > 65536:
            return self.send(413, {"error": "too large"})
        try:
            req = json.loads(self.rfile.read(n))
            out = handle(req)
        except (ValueError, KeyError, TypeError) as e:
            return self.send(400, {"error": f"bad request: {e}"})
        self.send(202) if out is None else self.send(200, out)

    def do_GET(self):
        self.send(405, {"error": "POST only"})


if __name__ == "__main__":
    ThreadingHTTPServer((os.environ.get("MEMQ_HOST", "0.0.0.0"), int(os.environ.get("MEMQ_PORT", "8951"))), H).serve_forever()
