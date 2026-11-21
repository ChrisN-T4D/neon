#!/usr/bin/env python3
"""roomorg: the data tool behind Neon's room-organizer skill.

House -> rooms -> spots -> items, plus profile answers, history, tasks, sessions.
SQLite file lives in ./data (override with ROOMORG_DB). Every command prints JSON.
Photos and the database stay on this machine. Stdlib only.

Usage: roomorg.py <command> [args]   (roomorg.py --help for the list)
"""
import argparse, json, os, sqlite3, sys, datetime

HERE = os.path.dirname(os.path.abspath(__file__))
DB = os.environ.get("ROOMORG_DB", os.path.join(HERE, "data", "house.db"))
STATES = ["new", "photographed", "interviewed", "planned", "in progress", "tidy"]
MOBILITY = ["permanent", "semi-movable", "movable"]
DISPOSITION = ["keep", "relocate", "donate", "trash", "buy", "undecided"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS rooms(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, state TEXT NOT NULL DEFAULT 'new',
  goal TEXT, approach TEXT, notes TEXT, updated TEXT);
CREATE TABLE IF NOT EXISTS spots(id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id), name TEXT NOT NULL,
  belongs TEXT, height_cm REAL, photo TEXT, frame_ref TEXT, UNIQUE(room_id, name));
CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL REFERENCES rooms(id), spot_id INTEGER REFERENCES spots(id),
  name TEXT NOT NULL, kind TEXT, qty INTEGER DEFAULT 1, mobility TEXT DEFAULT 'movable', disposition TEXT DEFAULT 'undecided',
  expires TEXT, check_by TEXT, consumable INTEGER DEFAULT 0, confidence TEXT DEFAULT 'guess', photo TEXT, note TEXT, updated TEXT);
CREATE TABLE IF NOT EXISTS profile(id INTEGER PRIMARY KEY, room_id INTEGER, key TEXT NOT NULL, value TEXT, UNIQUE(room_id, key));
CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, room_id INTEGER, note TEXT NOT NULL, at TEXT);
CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL, spot_id INTEGER, title TEXT NOT NULL,
  effort_min INTEGER DEFAULT 10, buy INTEGER DEFAULT 0, status TEXT DEFAULT 'todo', created TEXT, done_at TEXT);
CREATE TABLE IF NOT EXISTS sessions(id INTEGER PRIMARY KEY, room_id INTEGER NOT NULL, spot_id INTEGER, minutes INTEGER,
  changes TEXT, next TEXT, at TEXT);
"""

# Method-selection weights. HYPOTHESIS: untested mapping from the plan (section 4); adjust after real use.
# answer key -> value -> {method: weight}
WEIGHTS = {
    "q1_energy": {"daily10": {"routines": 2, "adhd_low_energy": 2, "four_boxes": 1}, "weekend_hour": {"four_boxes": 1, "container": 1},
                  "big_push": {"konmari": 2, "organizer_sequence": 2, "four_boxes": 1}},
    "q2_piles": {"dive": {"konmari": 1, "four_boxes": 1}, "freeze": {"adhd_low_energy": 3, "routines": 1}},
    "q3_hard_part": {"deciding": {"konmari": 2, "four_boxes": 1}, "doing": {"organizer_sequence": 2, "five_s": 1}},
    "q4_attachment": {"a_lot": {"death_cleaning": 3, "konmari": 1}, "some": {"konmari": 1}, "little": {"four_boxes": 1}},
    "q5_history": {"did_not_last": {"container": 2, "routines": 2}, "never_started": {"adhd_low_energy": 2, "four_boxes": 1},
                   "cant_find": {"organizer_sequence": 2, "five_s": 1}},
    "q6_returns": {"yes": {"container": 3, "habit_rules": 2}, "no": {}},
    "q7_others": {"shared": {"organizer_sequence": 1, "habit_rules": 1}, "alone": {}},
    "q8_win": {"calm": {"konmari": 1, "routines": 1}, "find_fast": {"organizer_sequence": 2, "five_s": 1},
               "workspace": {"five_s": 3}, "fewer_things": {"konmari": 2, "container": 1}, "emergency_ready": {"four_boxes": 1, "organizer_sequence": 1}},
    "q9_support": {"with_me": {"adhd_low_energy": 2}, "alone": {}},
}

# Interview questions for `next-question`. House level first, then the nine method questions (SKILL.md Pass 1). Plain wording; the engine only
# decides WHICH question is next and what values are legal. "skipped" is always a legal answer (every question can be skipped).
HOUSE_QUESTIONS = [
    ("who_lives", "Who lives here, pets included?"),
    ("matters_most", "What matters most to you about how the house works?"),
    ("time_energy", "How much time and energy do you really have for this: a few minutes a day, an hour on weekends, something else?"),
    ("budget_cap", "Is there a rough cap on what to spend on bins and gear?"),
    ("room_order", "Which rooms or areas should come first, and in what order would you like to do them?"),
]
METHOD_QUESTIONS = [
    ("q1_energy", "Which sounds most doable: ten minutes a day, an hour on a weekend, or one big push?",
     {"daily10": "ten minutes a day", "weekend_hour": "an hour on a weekend", "big_push": "one big push"}),
    ("q2_piles", "When you face a pile, do you tend to dive in or freeze up?", {"dive": "dive in", "freeze": "freeze up"}),
    ("q3_hard_part", "What is harder for you: deciding what to do with things, or actually doing it?", {"deciding": "deciding", "doing": "doing"}),
    ("q4_attachment", "How attached are you to your things?", {"a_lot": "a lot", "some": "some", "little": "a little"}),
    ("q5_history", "When you tried tidying before, what happened?",
     {"did_not_last": "it did not last", "never_started": "I never got started", "cant_find": "I could not find things afterwards"}),
    ("q6_returns", "Do tidied things and piles tend to come back?", {"yes": "yes", "no": "no"}),
    ("q7_others", "Do you share these spaces with other people?", {"shared": "shared", "alone": "just me"}),
    ("q8_win", "What would count as a win?",
     {"calm": "a calm room", "find_fast": "finding things fast", "workspace": "a good workspace", "fewer_things": "fewer things", "emergency_ready": "being emergency-ready"}),
    ("q9_support", "Would you rather do this with someone alongside you, such as me in the chat, or on your own?", {"with_me": "with me", "alone": "alone"}),
]
ROOM_QUESTIONS = [  # (key, text, how to save). The room goal lives in rooms.goal; the rest are profile answers for that room.
    ("room_permanent", "What in this room is permanent, what could move and where to, and what is fully movable?", "profile-set KEY VALUE --room ROOM"),
    ("room_spots", "What are the spots here, and what belongs in each one?", "spot-add ROOM NAME --belongs TEXT; then profile-set KEY done --room ROOM"),
    ("room_careful", "Is anything here fragile, sentimental, someone else's, or off limits?", "profile-set KEY VALUE --room ROOM"),
    ("room_users", "Who uses this room, and are there pets, kids, or limits such as stairs, weight or reach?", "profile-set KEY VALUE --room ROOM"),
    ("room_history", "What have you tried here before, what lasted for a while, what fell apart, and what do you hate about it?", "history-add ROOM NOTE; then profile-set KEY done --room ROOM"),
    ("room_goal", "What should this room be good at, and what is the first thing you would notice if it were better?", "room-set ROOM --goal TEXT"),
]
ROOM_COLUMNS = {"slug": "TEXT", "floor": "INTEGER", "plan_room_id": "TEXT", "width_m": "REAL", "length_m": "REAL"}


def now():
    return datetime.datetime.now().isoformat(timespec="seconds")


def conn():
    os.makedirs(os.path.dirname(DB), exist_ok=True)
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys=ON")
    c.executescript(SCHEMA)
    have = {r["name"] for r in c.execute("PRAGMA table_info(rooms)")}
    for col, typ in ROOM_COLUMNS.items():  # rooms gained plan metadata after the first release; older stores are upgraded in place
        if col not in have:
            c.execute(f"ALTER TABLE rooms ADD COLUMN {col} {typ}")
    return c


def out(x):
    print(json.dumps(x, indent=2, ensure_ascii=False, default=str))


def die(msg):
    print(json.dumps({"error": msg}), file=sys.stderr)
    sys.exit(2)


def room_id(c, name):
    r = c.execute("SELECT id FROM rooms WHERE name=?", (name,)).fetchone()
    if not r:
        die(f"no room named {name!r}; add it with room-add")
    return r["id"]


def spot_id(c, rid, name, create=False):
    if not name:
        return None
    r = c.execute("SELECT id FROM spots WHERE room_id=? AND name=?", (rid, name)).fetchone()
    if r:
        return r["id"]
    if not create:
        die(f"no spot {name!r} in that room; add it with spot-add")
    return c.execute("INSERT INTO spots(room_id,name) VALUES(?,?)", (rid, name)).lastrowid


def rows(cur):
    return [dict(r) for r in cur.fetchall()]


def cmd_init(a):
    c = conn(); c.commit(); out({"ok": True, "db": DB})


def upsert_room(c, name, goal=None, notes=None, slug=None, floor=None, plan_room_id=None, width_m=None, length_m=None):
    """Create a room (state 'new') or fill in plan metadata on an existing one. Never touches state, goal or existing notes."""
    cur = c.execute("INSERT OR IGNORE INTO rooms(name,goal,notes,updated) VALUES(?,?,?,?)", (name, goal, notes, now()))
    meta = {"slug": slug, "floor": floor, "plan_room_id": plan_room_id, "width_m": width_m, "length_m": length_m}
    for k, v in meta.items():
        if v is not None:
            c.execute(f"UPDATE rooms SET {k}=? WHERE name=?", (v, name))
    if cur.rowcount == 0 and notes is not None:
        c.execute("UPDATE rooms SET notes=? WHERE name=? AND notes IS NULL", (notes, name))
    return cur.rowcount == 1


def cmd_room_add(a):
    c = conn()
    upsert_room(c, a.name, a.goal, a.notes, a.slug, a.floor, a.plan_room_id, a.width_m, a.length_m)
    c.commit(); out({"ok": True, "room": a.name})


def cmd_rooms_import(a):
    """Bulk add or update rooms from JSON on stdin: [{"name":..,"slug":..,"floor":..,"plan_room_id":..,"width_m":..,"length_m":..,"notes":..}, ...]. Idempotent; state is kept."""
    c = conn(); added = updated = 0
    for r in json.load(sys.stdin):
        if not r.get("name"):
            die("every room needs a name")
        new = upsert_room(c, r["name"], notes=r.get("notes"), slug=r.get("slug"), floor=r.get("floor"), plan_room_id=r.get("plan_room_id"),
                          width_m=r.get("width_m"), length_m=r.get("length_m"))
        added += new; updated += not new
    c.commit(); out({"ok": True, "added": added, "updated": updated})


def cmd_room_state(a):
    if a.state not in STATES:
        die(f"state must be one of {STATES}")
    c = conn(); rid = room_id(c, a.room)
    c.execute("UPDATE rooms SET state=?, updated=? WHERE id=?", (a.state, now(), rid)); c.commit()
    out({"ok": True, "room": a.room, "state": a.state})


def cmd_room_set(a):
    c = conn(); rid = room_id(c, a.room)
    for f in ("goal", "approach", "notes"):
        v = getattr(a, f)
        if v is not None:
            c.execute(f"UPDATE rooms SET {f}=?, updated=? WHERE id=?", (v, now(), rid))
    c.commit(); out({"ok": True})


def cmd_spot_add(a):
    c = conn(); rid = room_id(c, a.room)
    c.execute("INSERT OR IGNORE INTO spots(room_id,name,belongs,height_cm,photo,frame_ref) VALUES(?,?,?,?,?,?)",
              (rid, a.name, a.belongs, a.height_cm, a.photo, a.frame_ref))
    c.commit(); out({"ok": True, "spot": a.name})


def cmd_item_add(a):
    if a.mobility not in MOBILITY:
        die(f"mobility must be one of {MOBILITY}")
    if a.disposition not in DISPOSITION:
        die(f"disposition must be one of {DISPOSITION}")
    c = conn(); rid = room_id(c, a.room); sid = spot_id(c, rid, a.spot, create=True)
    cur = c.execute("""INSERT INTO items(room_id,spot_id,name,kind,qty,mobility,disposition,expires,check_by,consumable,confidence,photo,note,updated)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""", (rid, sid, a.name, a.kind, a.qty, a.mobility, a.disposition, a.expires, a.check_by,
                                                  1 if a.consumable else 0, a.confidence, a.photo, a.note, now()))
    c.commit(); out({"ok": True, "id": cur.lastrowid})


def cmd_items_import(a):
    """Bulk add from JSON on stdin: [{"name":..,"spot":..,"kind":..,"qty":..,"mobility":..,"expires":..,"confidence":..}, ...]"""
    c = conn(); rid = room_id(c, a.room); n = 0
    for it in json.load(sys.stdin):
        sid = spot_id(c, rid, it.get("spot"), create=True)
        mob = it.get("mobility") if it.get("mobility") in MOBILITY else "movable"
        c.execute("""INSERT INTO items(room_id,spot_id,name,kind,qty,mobility,expires,consumable,confidence,photo,note,updated)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""", (rid, sid, it["name"], it.get("kind"), int(it.get("qty") or 1), mob, it.get("expires"),
                                                  1 if it.get("consumable") else 0, it.get("confidence") or "guess", a.photo, it.get("note"), now()))
        n += 1
    c.commit(); out({"ok": True, "added": n})


def cmd_item_update(a):
    c = conn(); sets, vals = [], []
    for f in ("name", "kind", "qty", "mobility", "disposition", "expires", "check_by", "confidence", "note"):
        v = getattr(a, f)
        if v is not None:
            if f == "mobility" and v not in MOBILITY: die(f"mobility must be one of {MOBILITY}")
            if f == "disposition" and v not in DISPOSITION: die(f"disposition must be one of {DISPOSITION}")
            sets.append(f"{f}=?"); vals.append(v)
    if a.spot:
        row = c.execute("SELECT room_id FROM items WHERE id=?", (a.id,)).fetchone()
        if not row: die("no such item")
        sets.append("spot_id=?"); vals.append(spot_id(c, row["room_id"], a.spot, create=True))
    if not sets: die("nothing to update")
    sets.append("updated=?"); vals.append(now()); vals.append(a.id)
    c.execute(f"UPDATE items SET {','.join(sets)} WHERE id=?", vals); c.commit(); out({"ok": True})


def cmd_item_list(a):
    c = conn(); q = """SELECT i.id,r.name room,s.name spot,i.name,i.kind,i.qty,i.mobility,i.disposition,i.expires,i.check_by,i.consumable,i.confidence,i.note
        FROM items i JOIN rooms r ON r.id=i.room_id LEFT JOIN spots s ON s.id=i.spot_id WHERE 1=1"""
    p = []
    if a.room: q += " AND r.name=?"; p.append(a.room)
    if a.spot: q += " AND s.name=?"; p.append(a.spot)
    if a.mobility: q += " AND i.mobility=?"; p.append(a.mobility)
    if a.disposition: q += " AND i.disposition=?"; p.append(a.disposition)
    if a.unsure: q += " AND i.confidence!='confirmed'"
    out(rows(c.execute(q + " ORDER BY r.name,s.name,i.name", p)))


def cmd_confirm(a):
    c = conn(); c.execute("UPDATE items SET confidence='confirmed', updated=? WHERE id=?", (now(), a.id)); c.commit(); out({"ok": True})


def cmd_where(a):
    c = conn()
    out(rows(c.execute("""SELECT i.id,r.name room,s.name spot,i.name,i.qty,i.confidence FROM items i JOIN rooms r ON r.id=i.room_id
        LEFT JOIN spots s ON s.id=i.spot_id WHERE i.name LIKE ? OR i.kind LIKE ?""", (f"%{a.text}%", f"%{a.text}%"))))


def cmd_profile_set(a):
    legal = {k: set(ch) for k, _t, ch in METHOD_QUESTIONS}.get(a.key)
    if legal and a.value != "skipped" and a.value not in legal:
        die(f"{a.key} must be one of {sorted(legal)} (or 'skipped')")
    c = conn(); rid = room_id(c, a.room) if a.room else None
    c.execute("DELETE FROM profile WHERE room_id IS ? AND key=?", (rid, a.key))
    c.execute("INSERT INTO profile(room_id,key,value) VALUES(?,?,?)", (rid, a.key, a.value)); c.commit(); out({"ok": True})


def cmd_profile_get(a):
    c = conn(); rid = room_id(c, a.room) if a.room else None
    out(rows(c.execute("SELECT key,value FROM profile WHERE room_id IS ? ORDER BY key", (rid,))))


def cmd_pick_method(a):
    """Rank methods from saved q1..q9 answers (house-wide answers, overridden by room answers). HYPOTHESIS mapping."""
    c = conn(); rid = room_id(c, a.room) if a.room else None
    ans = {r["key"]: r["value"] for r in c.execute("SELECT key,value FROM profile WHERE room_id IS NULL")}
    if rid:
        ans.update({r["key"]: r["value"] for r in c.execute("SELECT key,value FROM profile WHERE room_id=?", (rid,))})
    score, why = {}, {}
    for k, v in ans.items():
        for m, w in WEIGHTS.get(k, {}).get(v, {}).items():
            score[m] = score.get(m, 0) + w; why.setdefault(m, []).append(f"{k}={v}")
    ranked = sorted(score.items(), key=lambda kv: -kv[1])
    out({"answers_used": ans, "ranked": [{"method": m, "score": s, "because": why[m]} for m, s in ranked],
         "note": "Weights are an untested hypothesis. Top one or two become the approach; the user can override."})


def cmd_next_question(a):
    """Next unanswered interview question: house level + q1..q9 (no --room) or the frame questions for one room. Skipped ones are not asked again."""
    c = conn(); rid = room_id(c, a.room) if a.room else None
    have = {r["key"]: r["value"] for r in c.execute("SELECT key,value FROM profile WHERE room_id IS ?", (rid,))}
    if rid:
        if c.execute("SELECT goal FROM rooms WHERE id=?", (rid,)).fetchone()["goal"]:
            have.setdefault("room_goal", "answered")
        qs = [{"key": k, "scope": "room", "text": t, "save": h.replace("KEY", k)} for k, t, h in ROOM_QUESTIONS]
    else:
        qs = [{"key": k, "scope": "house", "text": t, "save": f"profile-set {k} VALUE"} for k, t in HOUSE_QUESTIONS]
        qs += [{"key": k, "scope": "house", "text": t, "choices": ch, "save": f"profile-set {k} CHOICE_KEY"} for k, t, ch in METHOD_QUESTIONS]
    open_ = [q for q in qs if q["key"] not in have]
    skipped = [q["key"] for q in qs if have.get(q["key"]) == "skipped"]
    base = {"scope": "room" if rid else "house", "room": a.room, "answered": len(qs) - len(open_) - len(skipped), "skipped": skipped, "remaining": len(open_)}
    if not open_:
        out({**base, "done": True, "next": None, "note": "Nothing left to ask here." + (" Skipped questions stay skipped unless the owner brings them back." if skipped else "")}); return
    out({**base, "done": False, "next": open_[0],
         "note": "Ask only this one, in plain words, then save the answer. With choices, map a free-text reply to the closest choice key. If the owner says skip, later or not sure, save the value 'skipped' (profile-set KEY skipped)."})


def cmd_history_add(a):
    c = conn(); rid = room_id(c, a.room); c.execute("INSERT INTO history(room_id,note,at) VALUES(?,?,?)", (rid, a.note, now())); c.commit(); out({"ok": True})


def cmd_task_add(a):
    c = conn(); rid = room_id(c, a.room); sid = spot_id(c, rid, a.spot, create=True)
    cur = c.execute("INSERT INTO tasks(room_id,spot_id,title,effort_min,buy,created) VALUES(?,?,?,?,?,?)",
                    (rid, sid, a.title, a.effort_min, 1 if a.buy else 0, now())); c.commit(); out({"ok": True, "id": cur.lastrowid})


def session_bucket(m):
    return 10 if m <= 10 else 20 if m <= 20 else 45


def cmd_task_list(a):
    """Open tasks smallest effort first, grouped into 10/20/45-minute sessions. Buy items are listed apart."""
    c = conn(); rid = room_id(c, a.room)
    ts = rows(c.execute("""SELECT t.id,s.name spot,t.title,t.effort_min,t.buy FROM tasks t LEFT JOIN spots s ON s.id=t.spot_id
        WHERE t.room_id=? AND t.status='todo' ORDER BY t.effort_min, t.id""", (rid,)))
    do = [t for t in ts if not t["buy"]]
    groups = {"10": [], "20": [], "45": []}
    for t in do:
        groups[str(session_bucket(t["effort_min"]))].append(t)
    out({"sessions": groups, "need_to_buy": [t for t in ts if t["buy"]]})


def cmd_task_done(a):
    c = conn(); c.execute("UPDATE tasks SET status=?, done_at=? WHERE id=?", ("skipped" if a.skip else "done", now(), a.id)); c.commit(); out({"ok": True})


def cmd_session_add(a):
    c = conn(); rid = room_id(c, a.room); sid = spot_id(c, rid, a.spot, create=True) if a.spot else None
    c.execute("INSERT INTO sessions(room_id,spot_id,minutes,changes,next,at) VALUES(?,?,?,?,?,?)", (rid, sid, a.minutes, a.changes, a.next, now())); c.commit(); out({"ok": True})


def cmd_status(a):
    """One-sentence-ready resume summary for a room (or all rooms)."""
    c = conn(); res = []
    for r in c.execute("SELECT * FROM rooms WHERE (? IS NULL OR name=?) ORDER BY name", (a.room, a.room)).fetchall():
        rid = r["id"]
        n = lambda q: c.execute(q, (rid,)).fetchone()[0]
        last = c.execute("SELECT minutes,changes,next,at FROM sessions WHERE room_id=? ORDER BY id DESC LIMIT 1", (rid,)).fetchone()
        res.append({"room": r["name"], "slug": r["slug"], "floor": r["floor"], "plan_room_id": r["plan_room_id"],
                    "width_m": r["width_m"], "length_m": r["length_m"], "state": r["state"], "goal": r["goal"], "approach": r["approach"],
                    "spots": n("SELECT COUNT(*) FROM spots WHERE room_id=?"), "items": n("SELECT COUNT(*) FROM items WHERE room_id=?"),
                    "items_unconfirmed": n("SELECT COUNT(*) FROM items WHERE room_id=? AND confidence!='confirmed'"),
                    "open_tasks": n("SELECT COUNT(*) FROM tasks WHERE room_id=? AND status='todo'"), "last_session": dict(last) if last else None})
    out(res)


def cmd_due(a):
    """Items whose expiry or check-by date is within N days (default 60), or already past."""
    c = conn(); lim = (datetime.date.today() + datetime.timedelta(days=a.days)).isoformat()
    out(rows(c.execute("""SELECT r.name room,s.name spot,i.name,i.qty,i.expires,i.check_by FROM items i JOIN rooms r ON r.id=i.room_id
        LEFT JOIN spots s ON s.id=i.spot_id WHERE (i.expires IS NOT NULL AND i.expires<=?) OR (i.check_by IS NOT NULL AND i.check_by<=?)
        ORDER BY COALESCE(i.expires,i.check_by)""", (lim, lim))))


def cmd_export(a):
    """Markdown inventory of one room: text only, safe to show a cloud engine once the user has approved it."""
    c = conn(); rid = room_id(c, a.room); r = c.execute("SELECT * FROM rooms WHERE id=?", (rid,)).fetchone()
    lines = [f"# {r['name']} ({r['state']})", f"Goal: {r['goal'] or 'not set'}  Approach: {r['approach'] or 'not set'}", ""]
    for s in c.execute("SELECT * FROM spots WHERE room_id=? ORDER BY name", (rid,)).fetchall():
        lines.append(f"## {s['name']}" + (f" (belongs: {s['belongs']})" if s["belongs"] else ""))
        for i in c.execute("SELECT * FROM items WHERE spot_id=? ORDER BY name", (s["id"],)).fetchall():
            ex = f", expires {i['expires']}" if i["expires"] else ""
            lines.append(f"- {i['qty']} x {i['name']} [{i['mobility']}, {i['disposition']}{ex}]" + ("" if i["confidence"] == "confirmed" else " (unconfirmed)"))
        lines.append("")
    print("\n".join(lines))


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sp = p.add_subparsers(dest="cmd", required=True)
    def add(name, fn, *args, **kw):
        s = sp.add_parser(name, help=(fn.__doc__ or "").strip().split("\n")[0] or None)
        for a_ in args:
            flags, opts = a_
            s.add_argument(*flags, **opts)
        s.set_defaults(fn=fn); return s
    R = (["room"], {})
    add("init", cmd_init)
    add("room-add", cmd_room_add, (["name"], {}), (["--goal"], {}), (["--notes"], {}), (["--slug"], {}), (["--floor"], {"type": int}),
        (["--plan-room-id"], {}), (["--width-m"], {"type": float}), (["--length-m"], {"type": float}))
    add("rooms-import", cmd_rooms_import)
    add("room-state", cmd_room_state, R, (["state"], {}))
    add("room-set", cmd_room_set, R, (["--goal"], {}), (["--approach"], {}), (["--notes"], {}))
    add("spot-add", cmd_spot_add, R, (["name"], {}), (["--belongs"], {}), (["--height-cm"], {"type": float}), (["--photo"], {}), (["--frame-ref"], {}))
    add("item-add", cmd_item_add, R, (["name"], {}), (["--spot"], {}), (["--kind"], {}), (["--qty"], {"type": int, "default": 1}),
        (["--mobility"], {"default": "movable"}), (["--disposition"], {"default": "undecided"}), (["--expires"], {}), (["--check-by"], {}),
        (["--consumable"], {"action": "store_true"}), (["--confidence"], {"default": "guess"}), (["--photo"], {}), (["--note"], {}))
    add("items-import", cmd_items_import, R, (["--photo"], {}))
    add("item-update", cmd_item_update, (["id"], {"type": int}), (["--name"], {}), (["--kind"], {}), (["--qty"], {"type": int}), (["--mobility"], {}),
        (["--disposition"], {}), (["--expires"], {}), (["--check-by"], {}), (["--confidence"], {}), (["--note"], {}), (["--spot"], {}))
    add("item-list", cmd_item_list, (["--room"], {}), (["--spot"], {}), (["--mobility"], {}), (["--disposition"], {}), (["--unsure"], {"action": "store_true"}))
    add("confirm", cmd_confirm, (["id"], {"type": int}))
    add("where", cmd_where, (["text"], {}))
    add("profile-set", cmd_profile_set, (["key"], {}), (["value"], {}), (["--room"], {}))
    add("profile-get", cmd_profile_get, (["--room"], {}))
    add("next-question", cmd_next_question, (["--room"], {}))
    add("pick-method", cmd_pick_method, (["--room"], {}))
    add("history-add", cmd_history_add, R, (["note"], {}))
    add("task-add", cmd_task_add, R, (["title"], {}), (["--spot"], {}), (["--effort-min"], {"type": int, "default": 10}), (["--buy"], {"action": "store_true"}))
    add("task-list", cmd_task_list, R)
    add("task-done", cmd_task_done, (["id"], {"type": int}), (["--skip"], {"action": "store_true"}))
    add("session-add", cmd_session_add, R, (["--spot"], {}), (["--minutes"], {"type": int}), (["--changes"], {}), (["--next"], {}))
    add("status", cmd_status, (["--room"], {}))
    add("due", cmd_due, (["--days"], {"type": int, "default": 60}))
    add("export", cmd_export, R)
    a = p.parse_args(); a.fn(a)


if __name__ == "__main__":
    main()
