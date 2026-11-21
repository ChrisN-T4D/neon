#!/usr/bin/env python3
"""Docker guard for the maintenance channel: the ONLY way the maintenance container reaches Docker.

It sits on the Docker socket and answers a handful of requests, all scoped to this install's compose project:
  GET  /_ping, /version
  GET  /containers/json                  (forced to this project's containers)
  GET  /containers/<id>/json             (inspect; environment values hidden)
  GET  /containers/<id>/logs             (never follow; at most MAX_TAIL lines)
  POST /containers/<id>/restart
Everything else is refused: no exec, no create, no images, no volumes, no networks, nothing outside the project.
A Docker socket is the whole machine, so this list is kept short on purpose. Every allowed write is logged to stdout.
"""
import http.client, http.server, json, os, re, socket, sys, urllib.parse

PROJECT = os.environ.get("GUARD_PROJECT", "")
SOCKET = os.environ.get("GUARD_SOCKET", "/var/run/docker.sock")
PORT = int(os.environ.get("GUARD_PORT", "2375"))
MAX_TAIL, MAX_BODY = 5000, 8_000_000
VER = r"(?:/v\d+\.\d+)?"
ID = r"([A-Za-z0-9][A-Za-z0-9_.-]{0,127})"
RULES = [  # (method, pattern, kind)
    ("GET", re.compile(rf"^{VER}/_ping$"), "open"),
    ("GET", re.compile(rf"^{VER}/version$"), "open"),
    ("GET", re.compile(rf"^{VER}/containers/json$"), "list"),
    ("GET", re.compile(rf"^{VER}/containers/{ID}/json$"), "one"),
    ("GET", re.compile(rf"^{VER}/containers/{ID}/logs$"), "logs"),
    ("POST", re.compile(rf"^{VER}/containers/{ID}/restart$"), "restart"),
]


def decide(method, path):
    """(kind, container id or None) for an allowed request, or (None, None)."""
    for m, rx, kind in RULES:
        hit = rx.match(path)
        if m == method and hit:
            return kind, (hit.group(1) if hit.groups() else None)
    return None, None


def scoped_query(kind, query):
    """The query string actually sent to Docker: the project filter is forced on lists; logs never follow and are capped."""
    q = urllib.parse.parse_qs(query, keep_blank_values=True)
    if kind == "list":
        q.pop("filters", None)
        q["filters"] = [json.dumps({"label": [f"com.docker.compose.project={PROJECT}"]})]
    elif kind == "logs":
        q["follow"] = ["0"]
        tail = q.get("tail", ["200"])[0]
        q["tail"] = [str(min(int(tail), MAX_TAIL)) if tail.isdigit() else "200"]
        q.setdefault("stdout", ["1"]); q.setdefault("stderr", ["1"])
    elif kind == "restart":
        t = q.get("t", ["10"])[0]
        q = {"t": [str(min(int(t), 60)) if t.isdigit() else "10"]}
    return urllib.parse.urlencode(q, doseq=True)


def without_env(body):
    """Inspect output with environment VALUES removed (some services take passwords that way); the names stay, for diagnosis."""
    try:
        d = json.loads(body)
    except ValueError:
        return b"{}"
    cfg = d.get("Config") or {}
    if isinstance(cfg.get("Env"), list):
        cfg["Env"] = [e.split("=", 1)[0] + "=(hidden)" for e in cfg["Env"]]
    return json.dumps(d).encode()


class UnixConn(http.client.HTTPConnection):
    def __init__(self, path, timeout=70):
        super().__init__("localhost", timeout=timeout); self.unix_path = path

    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); self.sock.settimeout(self.timeout); self.sock.connect(self.unix_path)


def docker(method, path, sock=None):
    c = UnixConn(sock or SOCKET)
    try:
        c.request(method, path, headers={"Host": "docker"})
        r = c.getresponse(); body = r.read(MAX_BODY + 1)
        return r.status, r.getheader("Content-Type", "application/json"), body[:MAX_BODY]
    finally:
        c.close()


def in_project(cid, sock=None):
    status, _, body = docker("GET", f"/containers/{urllib.parse.quote(cid)}/json", sock)
    if status != 200:
        return False, None
    labels = (json.loads(body).get("Config") or {}).get("Labels") or {}
    return bool(PROJECT) and labels.get("com.docker.compose.project") == PROJECT, labels.get("com.docker.compose.service")


class Handler(http.server.BaseHTTPRequestHandler):
    server_version = "neon-dockerguard"
    sock = None  # tests point this at a fake Docker

    def _send(self, status, body, ctype="application/json"):
        self.send_response(status); self.send_header("Content-Type", ctype); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

    def _refuse(self, why):
        self._send(403, json.dumps({"message": f"refused by the maintenance Docker guard: {why}"}).encode())

    def _handle(self, method):
        u = urllib.parse.urlsplit(self.path)
        kind, cid = decide(method, u.path)
        if not kind:
            return self._refuse(f"{method} {u.path} is not allowed (only list, inspect, logs and restart of this install's containers)")
        if method == "POST" and int(self.headers.get("Content-Length") or 0) > 0:
            return self._refuse("a restart takes no body")
        if cid:
            ok, service = in_project(cid, self.sock)
            if not ok:
                return self._refuse("that container is not part of this install")
            if kind == "restart":
                print(f"dockerguard: restart {service or cid}", flush=True)
        q = scoped_query(kind, u.query)
        status, ctype, body = docker(method, f"{u.path}{'?' + q if q else ''}", self.sock)
        if kind == "one" and status == 200:
            body = without_env(body)
        self._send(status, body, ctype)

    def do_GET(self): self._handle("GET")
    def do_HEAD(self): self._refuse("HEAD is not allowed")
    def do_POST(self): self._handle("POST")
    def do_PUT(self): self._refuse("PUT is not allowed")
    def do_DELETE(self): self._refuse("DELETE is not allowed")

    def log_message(self, fmt, *args):  # quiet: allowed writes are printed above, refusals are visible to the caller
        pass


def own_project(sock=None):
    """The compose project this guard belongs to, read from its own container's labels (its hostname is its container id)."""
    try:
        status, _, body = docker("GET", f"/containers/{urllib.parse.quote(socket.gethostname())}/json", sock)
        return ((json.loads(body).get("Config") or {}).get("Labels") or {}).get("com.docker.compose.project", "") if status == 200 else ""
    except (OSError, ValueError):
        return ""


if __name__ == "__main__":
    PROJECT = PROJECT or own_project()
    if not PROJECT:
        sys.exit("dockerguard: cannot tell which install this is (no GUARD_PROJECT, no compose label); refusing to start")
    print(f"dockerguard: serving project {PROJECT} on :{PORT}", flush=True)
    http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
