"""Tests for the maintenance Docker guard, against a fake Docker on a Unix socket."""
import http.server, json, os, socketserver, tempfile, threading, unittest, urllib.error, urllib.request

os.environ["GUARD_PROJECT"] = "neon"
import guard  # noqa: E402

CONTAINERS = {"abc123": "neon", "neonsvc": "neon", "other1": "someone-else"}
SEEN = []


class FakeDocker(http.server.BaseHTTPRequestHandler):
    def _ok(self, body):
        b = json.dumps(body).encode(); self.send_response(200); self.send_header("Content-Type", "application/json"); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)

    def do_GET(self):
        SEEN.append(("GET", self.path)); cid = self.path.split("/")[2] if self.path.startswith("/containers/") else None
        if cid in CONTAINERS and self.path.endswith("/json"):
            return self._ok({"Id": cid, "Config": {"Env": ["DB_PASSWORD=hunter2", "TZ=UTC"], "Labels": {"com.docker.compose.project": CONTAINERS[cid], "com.docker.compose.service": "neon"}}})
        if cid and cid not in CONTAINERS and cid != "json":
            self.send_response(404); self.send_header("Content-Length", "0"); self.end_headers(); return
        self._ok({"path": self.path})

    def do_POST(self):
        SEEN.append(("POST", self.path)); self.send_response(204); self.send_header("Content-Length", "0"); self.end_headers()

    def log_message(self, *a): pass


class UnixServer(socketserver.ThreadingMixIn, socketserver.UnixStreamServer):
    daemon_threads = True

    def get_request(self):
        req, _ = super().get_request(); return req, ("local", 0)


class Guard(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(); sock = os.path.join(cls.dir, "docker.sock")
        cls.fake = UnixServer(sock, FakeDocker); threading.Thread(target=cls.fake.serve_forever, daemon=True).start()
        guard.Handler.sock = sock
        cls.srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), guard.Handler); threading.Thread(target=cls.srv.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown(); cls.fake.shutdown()

    def call(self, method, path, data=None):
        req = urllib.request.Request(self.base + path, method=method, data=data)
        try:
            with urllib.request.urlopen(req, timeout=5) as r: return r.status, r.read()
        except urllib.error.HTTPError as e: return e.code, e.read()

    def setUp(self): SEEN.clear()

    def test_only_the_listed_requests_are_allowed(self):
        for method, path in [("POST", "/containers/create"), ("POST", "/v1.45/containers/abc123/exec"), ("POST", "/exec/x/start"), ("GET", "/images/json"),
                             ("GET", "/volumes"), ("DELETE", "/containers/abc123"), ("POST", "/containers/abc123/kill"), ("POST", "/containers/abc123/stop"),
                             ("GET", "/containers/abc123/archive"), ("POST", "/build"), ("GET", "/info"), ("PUT", "/containers/abc123/archive")]:
            status, _ = self.call(method, path, b"" if method in ("POST", "PUT") else None)
            self.assertEqual(status, 403, f"{method} {path}")
        self.assertEqual([s for s in SEEN if s[0] == "POST"], [], "nothing refused reached Docker")

    def test_lists_are_forced_to_this_project(self):
        status, body = self.call("GET", "/v1.45/containers/json?all=1&filters=%7B%7D")
        self.assertEqual(status, 200)
        sent = json.loads(body)["path"]
        self.assertIn("com.docker.compose.project%3Dneon", sent.replace("%22", "")); self.assertIn("all=1", sent)

    def test_containers_of_other_projects_are_refused(self):
        self.assertEqual(self.call("GET", "/containers/other1/json")[0], 403)
        self.assertEqual(self.call("POST", "/containers/other1/restart", b"")[0], 403)
        self.assertEqual(self.call("GET", "/containers/missing/logs")[0], 403)
        self.assertNotIn(("POST", "/containers/other1/restart?t=10"), SEEN)

    def test_restart_and_logs_of_this_project(self):
        self.assertEqual(self.call("POST", "/containers/abc123/restart?t=999", b"")[0], 204)
        self.assertIn(("POST", "/containers/abc123/restart?t=60"), SEEN, "the wait is capped")
        status, body = self.call("GET", "/containers/abc123/logs?follow=1&tail=999999")
        self.assertEqual(status, 200)
        sent = json.loads(body)["path"]; self.assertIn("follow=0", sent); self.assertIn("tail=5000", sent)

    def test_inspect_hides_environment_values(self):
        status, body = self.call("GET", "/containers/abc123/json")
        self.assertEqual(status, 200); self.assertNotIn(b"hunter2", body)
        self.assertEqual(json.loads(body)["Config"]["Env"], ["DB_PASSWORD=(hidden)", "TZ=(hidden)"])

    def test_a_restart_with_a_body_is_refused(self):
        self.assertEqual(self.call("POST", "/containers/abc123/restart", b'{"x":1}')[0], 403)


if __name__ == "__main__":
    unittest.main()
