import sqlite3
import json
import hashlib
import threading
import time

def redact_args(tool, args):
    out = {}
    for k, v in args.items():
        if k in ("text", "title", "to", "question", "reason", "details"):   # the last three are an approval card's words: lengths and hashes only
            if isinstance(v, str):
                h = hashlib.sha256(v.encode("utf-8")).hexdigest()[:12]
                out[k] = {"len": len(v), "sha256": h}
            elif isinstance(v, list) and all(isinstance(x, str) for x in v):
                joined = "\n".join(v)
                out[k] = {"len": len(joined), "sha256": hashlib.sha256(joined.encode("utf-8")).hexdigest()[:12]}
            else:
                out[k] = {"len": 0, "sha256": "n/a"}
        else:
            out[k] = v
    return json.dumps(out, separators=(",", ":"))

class AuditLog:
    def __init__(self, path):
        self._lock = threading.Lock()
        self.conn = sqlite3.connect(str(path), check_same_thread=False)
        self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("""
            CREATE TABLE IF NOT EXISTS audit (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts INTEGER,
                agent TEXT,
                device TEXT,
                tool TEXT,
                args_redacted TEXT,
                tier TEXT,
                confirmed INTEGER,
                status TEXT,
                ms INTEGER
            )
        """)
        self.conn.commit()

    def record(self, agent, device, tool, args, tier, confirmed, status, ms, ts=None):
        if ts is None:
            ts = int(time.time())
        args_redacted = redact_args(tool, args)
        # confirmed: None = no confirmation was needed (NULL), True = user approved, False = user declined/timed out.
        conf = None if confirmed is None else int(bool(confirmed))
        with self._lock:
            cur = self.conn.execute(
                "INSERT INTO audit (ts, agent, device, tool, args_redacted, tier, confirmed, status, ms) VALUES (?,?,?,?,?,?,?,?,?)",
                (ts, agent, device, tool, args_redacted, tier, conf, status, ms)
            )
            self.conn.commit()
            return cur.lastrowid

    def tail(self, limit=50):
        with self._lock:
            rows = self.conn.execute(
                "SELECT id, ts, agent, device, tool, args_redacted, tier, confirmed, status, ms FROM audit ORDER BY id DESC LIMIT ?",
                (limit,)
            ).fetchall()
        out = []
        for r in rows:
            out.append({
                "id": r[0], "ts": r[1], "agent": r[2], "device": r[3], "tool": r[4],
                "args_redacted": r[5], "tier": r[6], "confirmed": None if r[7] is None else bool(r[7]),
                "status": r[8], "ms": r[9]
            })
        return out

    def count(self):
        with self._lock:
            return self.conn.execute("SELECT COUNT(*) FROM audit").fetchone()[0]
