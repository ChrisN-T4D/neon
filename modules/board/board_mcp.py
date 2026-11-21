#!/usr/bin/env python3
"""MCP server (streamable HTTP, JSON responses) that lets chat agents work the AI Agent Board.

Wraps the board REST API; the board API key never leaves this process. Cards are created in the backlog,
tagged with provenance, and moves follow the board's own transition rules. Starting a card is allowed.
Env: BOARD_URL (default http://127.0.0.1:8080), BOARD_KEY_FILE (a .env holding API_KEY=...),
BOARD_MCP_TOKEN_FILE (bearer token, one line), BOARD_MCP_PORT (default 8952), BOARD_MCP_HOST (default 127.0.0.1).
"""
import hashlib, hmac, json, os, time, urllib.error, urllib.parse, urllib.request

BOARD = os.environ.get("BOARD_URL", "http://127.0.0.1:8080").rstrip("/")
TOKEN = open(os.path.expanduser(os.environ.get("BOARD_MCP_TOKEN_FILE", "~/.config/board-mcp/token"))).read().strip()
KEY = next(l.split("=", 1)[1].strip() for l in open(os.path.expanduser(os.environ["BOARD_KEY_FILE"])) if l.startswith("API_KEY="))
SERVER = {"name": "board", "version": "1.0"}
COLUMNS = ["backlog", "in-progress", "review", "done"]
PRIORITIES = ["low", "medium", "high", "critical"]
AGENTS = ["claude", "codex", "opencode"]
MAX_TEXT = 20000


class BoardError(Exception):
    pass


def api(method, path, body=None, headers=None):
    req = urllib.request.Request(BOARD + path, method=method, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json", **(headers or {})})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read()).get("error", "")
        except Exception:
            msg = ""
        raise BoardError(f"board refused ({e.code}): {msg}")
    except urllib.error.URLError as e:
        raise BoardError(f"board unreachable: {e.reason}")


def project_id(ref):
    """Resolve a project by id, name or alias (case-insensitive)."""
    projects = api("GET", "/api/projects")
    ref = (ref or "").strip().lower()
    hits = [p for p in projects if ref in (p["id"].lower(), p["name"].lower(), *[a.lower() for a in p.get("aliases") or []])]
    if not hits:
        raise BoardError(f"no project '{ref}'; call board_projects for the list")
    if len(hits) > 1:
        raise BoardError(f"project '{ref}' is ambiguous")
    return hits[0]["id"]


def brief(t):
    return {k: t.get(k) for k in ("id", "title", "description", "model", "columnId", "priority", "agentType", "agentStatus", "summary", "createdAt", "startedAt", "completedAt") if t.get(k) is not None}


def prov(args):
    p = {"requestedBy": "omnigent", "sourcePlatform": "omnigent"}
    if args.get("session"):
        p["sourceSession"] = str(args["session"])[:200]
    if args.get("profile"):
        p["sourceProfile"] = str(args["profile"])[:100]
    return p


def check_text(args, *keys):
    for k in keys:
        if len(args.get(k) or "") > MAX_TEXT:
            raise BoardError(f"{k} over {MAX_TEXT} chars")


def tool_projects(a):
    return [{"id": p["id"], "name": p["name"], "aliases": p.get("aliases") or [], "repoPath": p.get("repoPath"),
             "defaultAgent": p.get("defaultAgentType"), "cards": p.get("taskCounts")} for p in api("GET", "/api/projects")]


SUMMARY_DEFAULT = 300  # a list is for choosing a card; the long agent summary is read with board_card_events
DESCRIPTION_DEFAULT = 200  # descriptions run to 5000 chars; a whole backlog of them was ~98 KB and overflowed the chat tool-result limit
MAX_LIST = 200
# A list reply never goes past this many characters of JSON. A bigger reply is spilled by the chat harness into a
# file under ~/.claude that the Neon gateway refuses to read, so the agent could not see the cards at all.
LIST_BUDGET = 30000


def whole(a, key, default, lo, hi, what=""):
    n = a.get(key, default)
    if isinstance(n, str) and n.strip().isascii() and n.strip().isdigit():
        n = int(n.strip())  # chat clients often send a number as text ("0"); a whole number in text is fine
    if isinstance(n, bool) or not isinstance(n, int) or not lo <= n <= hi:
        raise BoardError(f"{key} must be a whole number from {lo} to {hi}{what}")
    return n


def cut(card, key, n):
    s = card.get(key)
    if n and isinstance(s, str) and len(s) > n:
        card[key] = s[:n].rstrip() + "\u2026"
        card[key + "Truncated"] = True


def tool_list(a):
    ref = str(a.get("card") or "").strip().lower()
    if ref and len(ref) < 6:
        raise BoardError("card must be a card id, or the first 6 or more characters of one")
    # one named card gets its whole summary and description unless told otherwise
    sn = whole(a, "summaryChars", 0 if ref else SUMMARY_DEFAULT, 0, MAX_TEXT, " (0 = the full summary)")
    dn = whole(a, "descriptionChars", 0 if ref else DESCRIPTION_DEFAULT, 0, MAX_TEXT, " (0 = the full description)")
    limit = whole(a, "limit", MAX_LIST, 1, MAX_LIST)
    offset = whole(a, "offset", 0, 0, 100000)
    q = urllib.parse.urlencode({"projectId": project_id(a["project"])})
    matched = []
    for t in api("GET", f"/api/tasks?{q}"):
        if a.get("column") and t["columnId"] != a["column"]:
            continue
        if ref and not str(t.get("id", "")).lower().startswith(ref):
            continue
        matched.append(t)
    if ref and not matched:
        raise BoardError(f"no card starting '{ref}' on that board (check the column, or call without card to see the list)")
    if ref and len(matched) > 1:
        raise BoardError(f"'{ref}' matches {len(matched)} cards; give more of the id")
    cards, size = [], 0
    for t in matched[offset:offset + limit]:
        b = brief(t)
        cut(b, "summary", sn)
        cut(b, "description", dn)
        w = len(json.dumps(b, indent=1)) + 2
        if cards and not ref and size + w > LIST_BUDGET:
            break  # keep the reply small; the marker below says where to resume
        cards.append(b)
        size += w
    end = offset + len(cards)
    if end < len(matched):
        cards.append({"more": True, "returned": len(cards), "total": len(matched), "offset": offset, "nextOffset": end,
                      "note": f"List cut short to keep the reply small. Call again with offset={end} for the rest."})
    return cards


def tool_create(a):
    check_text(a, "title", "description")
    pid = project_id(a["project"])
    desc = a.get("description", "")
    if a.get("profile"):
        desc = f"profile: {a['profile']}\n\n{desc}"
    body = {"projectId": pid, "title": a["title"], "description": desc, "columnId": "backlog", "provenance": prov(a)}
    for k in ("priority", "agentType"):
        if a.get(k):
            body[k] = a[k]
    key = "mcp-" + hashlib.sha256(f"{pid}|{a['title']}|{desc}".encode()).hexdigest()[:40]
    return brief(api("POST", "/api/tasks", body, {"Idempotency-Key": key}))


def tool_update(a):
    check_text(a, "title", "description")
    body = {k: a[k] for k in ("title", "description", "priority", "agentType", "model") if k in a}
    if not body:
        raise BoardError("nothing to update")
    return brief(api("PATCH", f"/api/tasks/{urllib.parse.quote(a['card'])}", body))


def tool_move(a):
    if a["column"] not in COLUMNS:
        raise BoardError(f"column must be one of {COLUMNS}")
    return brief(api("PATCH", f"/api/tasks/{urllib.parse.quote(a['card'])}", {"columnId": a["column"]}))


def tool_delete(a):
    """Permanently delete one card. Scoped to one named board, a unique id prefix (6+ chars) and the card's exact
    title, so a typo or a stale id cannot remove the wrong card. The board itself refuses a card whose agent is running."""
    ref = str(a.get("card") or "").strip().lower()
    if len(ref) < 6:
        raise BoardError("card must be a card id, or the first 6 or more characters of one")
    want = " ".join(str(a.get("title") or "").split()).lower()
    if not want:
        raise BoardError("title is required: the card's exact title, as a check that this is the card you mean")
    q = urllib.parse.urlencode({"projectId": project_id(a["project"])})
    hits = [t for t in api("GET", f"/api/tasks?{q}") if str(t.get("id", "")).lower().startswith(ref)]
    if not hits:
        raise BoardError(f"no card starting '{ref}' on that board; nothing deleted")
    if len(hits) > 1:
        raise BoardError(f"'{ref}' matches {len(hits)} cards; give more of the id; nothing deleted")
    card = hits[0]
    if " ".join(str(card.get("title") or "").split()).lower() != want:
        raise BoardError(f"that card is titled '{card.get('title')}', which is not the title you gave; nothing deleted")
    api("DELETE", f"/api/tasks/{urllib.parse.quote(card['id'])}")
    return {"deleted": card["id"], "title": card.get("title"), "column": card.get("columnId")}


def tool_start(a):
    return brief(api("POST", f"/api/tasks/{urllib.parse.quote(a['card'])}/run", {}))


def tool_events(a):
    ev = api("GET", f"/api/tasks/{urllib.parse.quote(a['card'])}/events?limit={int(a.get('limit', 20))}")
    return [{"type": e.get("type"), "content": (e.get("content") or "")[:600]} for e in ev]



def tool_create_project(a):
    name = (a.get("name") or "").strip()
    if not name or len(name) > 120:
        raise BoardError("name required, max 120 chars")
    if any(p["name"].lower() == name.lower() for p in api("GET", "/api/projects")):
        raise BoardError(f"project '{name}' already exists")
    body = {"name": name}
    if a.get("repoPath"):
        body["repoPath"] = a["repoPath"]
    if a.get("aliases"):
        body["aliases"] = a["aliases"]
    p = api("POST", "/api/projects", body)
    if a.get("defaultAgent"):
        p = api("PATCH", f"/api/projects/{urllib.parse.quote(p['id'])}", {"defaultAgentType": a["defaultAgent"]})
    return {"id": p["id"], "name": p["name"], "aliases": p.get("aliases") or [], "repoPath": p.get("repoPath"), "defaultAgent": p.get("defaultAgentType")}


def schema(props, required):
    return {"type": "object", "required": required, "properties": props}


S = {"type": "string"}
TOOLS = {
    "board_projects": ("List the boards (projects) with folders, default agent and card counts. Each project is its own board.",
                       schema({}, []), tool_projects),
    "board_list_cards": (f"List cards on one project's board, optionally only one column. In a list each card's description is cut to {DESCRIPTION_DEFAULT} characters and its summary to {SUMMARY_DEFAULT} "
                         "(the card then has descriptionTruncated / summaryTruncated: true) so a whole column stays small. "
                         f"A reply is also capped at about {LIST_BUDGET // 1000}k characters: when a column is bigger, the last item is {{\"more\": true, \"nextOffset\": N, ...}}, so call again with offset=N until it is gone. "
                         "To read one card in full, pass card (its id, or the first 6 or more characters): you get just that card with its whole description and summary. "
                         "board_card_events shows the agent's run messages. descriptionChars / summaryChars change the cuts (0 = the full text).",
                         schema({"project": S, "column": {"type": "string", "enum": COLUMNS},
                                 "card": {"type": "string", "description": "A card id or the first 6+ characters of one: return only that card, with its full description and summary."},
                                 "summaryChars": {"type": "integer", "minimum": 0, "maximum": MAX_TEXT, "description": f"Cut each summary to this many characters; 0 for the full text. Default {SUMMARY_DEFAULT} for a list, 0 when card is given."},
                                 "descriptionChars": {"type": "integer", "minimum": 0, "maximum": MAX_TEXT, "description": f"Cut each description to this many characters; 0 for the full text. Default {DESCRIPTION_DEFAULT} for a list, 0 when card is given."},
                                 "limit": {"type": "integer", "minimum": 1, "maximum": MAX_LIST, "description": f"At most this many cards (default and maximum {MAX_LIST}; the size cap may return fewer)."},
                                 "offset": {"type": "integer", "minimum": 0, "description": "Skip this many cards: the nextOffset from a cut-short list."}},
                                ["project"]), tool_list),
    "board_create_project": ("Create a new board (project). repoPath must be an absolute folder under the allowed roots (the server refuses others). Check board_projects first to avoid duplicates.",
                             schema({"name": S, "repoPath": S, "aliases": {"type": "array", "items": S}, "defaultAgent": {"type": "string", "enum": AGENTS}}, ["name"]), tool_create_project),
    "board_create_card": ("Create a card in a project's backlog. Check board_list_cards first to avoid duplicates. "
                          "Put what to do and how to know it is done in the description.",
                          schema({"project": S, "title": S, "description": S, "priority": {"type": "string", "enum": PRIORITIES},
                                  "agentType": {"type": "string", "enum": AGENTS}, "profile": {"type": "string", "description": "a short label for the kind of work, e.g. Code or Writing"},
                                  "session": {"type": "string", "description": "this chat's session id, if known"}}, ["project", "title"]), tool_create),
    "board_update_card": ("Edit a card's title, description, priority or agent.",
                          schema({"card": S, "title": S, "description": S, "priority": {"type": "string", "enum": PRIORITIES},
                                  "agentType": {"type": "string", "enum": AGENTS}}, ["card"]), tool_update),
    "board_move_card": ("Move a card between columns. Allowed: backlog->in-progress, in-progress->backlog|review, review->done|in-progress, done->in-progress.",
                        schema({"card": S, "column": {"type": "string", "enum": COLUMNS}}, ["card", "column"]), tool_move),
    "board_delete_card": ("Permanently delete one card and its run history from a project's board. This cannot be undone, so the user approves each delete. "
                          "Give project, card (its id, or the first 6+ characters) and title (the card's exact title, to confirm it is the right card). "
                          "If the work is merely finished, move the card to done instead. A card whose agent is running cannot be deleted.",
                          schema({"project": S, "card": S, "title": S}, ["project", "card", "title"]), tool_delete),
    "board_start_card": ("Start the card's agent on its project folder. Moves the card to in-progress. Only start a card the user asked you to start.",
                         schema({"card": S}, ["card"]), tool_start),
    "board_card_events": ("Read the latest agent events/output for a card.",
                          schema({"card": S, "limit": {"type": "integer"}}, ["card"]), tool_events),
}


def call(name, args):
    if name not in TOOLS:
        raise BoardError(f"unknown tool {name}")
    try:
        out = TOOLS[name][2](args)
    except KeyError as e:
        raise BoardError(f"missing argument {e}")
    return json.dumps(out, indent=1)


def handle(req):
    m, rid = req.get("method"), req.get("id")
    if rid is None:
        return None
    if m == "initialize":
        return {"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": req.get("params", {}).get("protocolVersion", "2025-03-26"),
                "capabilities": {"tools": {}}, "serverInfo": SERVER}}
    if m == "tools/list":
        return {"jsonrpc": "2.0", "id": rid, "result": {"tools": [{"name": n, "description": d, "inputSchema": s} for n, (d, s, _) in TOOLS.items()]}}
    if m == "tools/call":
        p = req.get("params", {})
        try:
            text, err = call(p.get("name"), p.get("arguments") or {}), False
        except BoardError as e:
            text, err = str(e), True
        return {"jsonrpc": "2.0", "id": rid, "result": {"content": [{"type": "text", "text": text}], "isError": err}}
    if m == "ping":
        return {"jsonrpc": "2.0", "id": rid, "result": {}}
    return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": "method not found"}}


from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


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
        if not hmac.compare_digest(self.headers.get("authorization", "").encode(), f"Bearer {TOKEN}".encode()):
            return self.send(401, {"error": "unauthorized"})
        if self.path.rstrip("/") != "/mcp":
            return self.send(404, {"error": "not found"})
        n = int(self.headers.get("content-length", 0))
        if n > 65536:
            return self.send(413, {"error": "too large"})
        try:
            out = handle(json.loads(self.rfile.read(n)))
        except (ValueError, KeyError, TypeError) as e:
            return self.send(400, {"error": f"bad request: {e}"})
        self.send(202) if out is None else self.send(200, out)

    def do_GET(self):
        self.send(405, {"error": "POST only"})


if __name__ == "__main__":
    ThreadingHTTPServer((os.environ.get("BOARD_MCP_HOST", "127.0.0.1"), int(os.environ.get("BOARD_MCP_PORT", "8952"))), H).serve_forever()
