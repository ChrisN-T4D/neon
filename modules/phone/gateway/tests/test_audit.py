import json
from phone_gateway.audit import AuditLog, redact_args


def test_redacts_sensitive_values():
    out = redact_args("phone.send_sms", {"to": "+15551234567", "text": "secret meeting at 5", "extra": 3})
    d = json.loads(out)
    assert "secret" not in out and "+1555" not in out
    assert d["text"]["len"] == len("secret meeting at 5") and len(d["text"]["sha256"]) == 12
    assert d["extra"] == 3


def test_record_and_tail_newest_first(tmp_path):
    log = AuditLog(tmp_path / "audit.db")
    log.record("claude", "dev1", "phone.ring", {"seconds": 5}, "auto", None, "ok", 12, ts=100)
    log.record("neon", "dev1", "phone.notify", {"text": "hello world"}, "auto", None, "ok", 7, ts=200)
    rows = log.tail(10)
    assert [r["tool"] for r in rows] == ["phone.notify", "phone.ring"]
    assert log.count() == 2
    assert "hello world" not in json.dumps(rows)
    assert log.tail(1)[0]["agent"] == "neon"


def test_raw_text_never_reaches_the_database_file(tmp_path):
    p = tmp_path / "audit.db"
    log = AuditLog(p)
    log.record("a", "d", "phone.send_sms", {"to": "+15559998888", "text": "needle-in-haystack"}, "confirm", True, "ok", 1)
    for f in tmp_path.iterdir():  # includes WAL files
        blob = f.read_bytes()
        assert b"needle-in-haystack" not in blob and b"+15559998888" not in blob


def test_confirmed_keeps_three_states(tmp_path):
    log = AuditLog(tmp_path / "audit.db")
    for c in (None, True, False):
        log.record("a", "d", "phone.torch", {"state": "on"}, "auto", c, "ok", 1)
    assert [r["confirmed"] for r in reversed(log.tail(3))] == [None, True, False]
