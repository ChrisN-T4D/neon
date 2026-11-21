import json, os, subprocess, sys, tempfile, unittest, datetime

HERE = os.path.dirname(os.path.abspath(__file__))


class RoomOrg(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.env = dict(os.environ, ROOMORG_DB=os.path.join(self.tmp, "t.db"))

    def run_cmd(self, *args, stdin=None, ok=True):
        r = subprocess.run([sys.executable, os.path.join(HERE, "roomorg.py"), *args], input=stdin, capture_output=True, text=True, env=self.env)
        if ok:
            self.assertEqual(r.returncode, 0, r.stderr)
            return json.loads(r.stdout) if r.stdout.strip().startswith(("{", "[")) else r.stdout
        self.assertNotEqual(r.returncode, 0)
        return r.stderr

    def test_flow(self):
        self.run_cmd("room-add", "Back door", "--goal", "count and bin supplies")
        self.run_cmd("items-import", "Back door", "--photo", "p1.jpg", stdin=json.dumps([
            {"name": "flashlight", "spot": "floor", "qty": 3, "kind": "flashlight"},
            {"name": "water", "spot": "floor", "qty": 6, "expires": "2020-01-01", "consumable": True, "mobility": "bogus"}]))
        items = self.run_cmd("item-list", "--room", "Back door")
        self.assertEqual(len(items), 2)
        self.assertEqual({i["mobility"] for i in items}, {"movable"})  # bad mobility falls back
        self.assertEqual(self.run_cmd("where", "flash")[0]["spot"], "floor")
        self.assertEqual(len(self.run_cmd("item-list", "--unsure")), 2)
        self.run_cmd("confirm", str(items[0]["id"]))
        self.assertEqual(len(self.run_cmd("item-list", "--unsure")), 1)
        self.assertEqual(self.run_cmd("due", "--days", "0")[0]["name"], "water")  # expired
        self.run_cmd("item-update", str(items[0]["id"]), "--spot", "shelf", "--disposition", "keep")
        self.run_cmd("item-update", str(items[0]["id"]), "--mobility", "nope", ok=False)

    def test_tasks_group_by_effort(self):
        self.run_cmd("room-add", "R")
        self.run_cmd("task-add", "R", "move shelf", "--effort-min", "40")
        self.run_cmd("task-add", "R", "sort pile", "--effort-min", "8")
        self.run_cmd("task-add", "R", "label bins", "--effort-min", "15")
        self.run_cmd("task-add", "R", "bins", "--buy")
        t = self.run_cmd("task-list", "R")
        self.assertEqual([x["title"] for x in t["sessions"]["10"]], ["sort pile"])
        self.assertEqual([x["title"] for x in t["sessions"]["20"]], ["label bins"])
        self.assertEqual([x["title"] for x in t["sessions"]["45"]], ["move shelf"])
        self.assertEqual([x["title"] for x in t["need_to_buy"]], ["bins"])

    def test_state_and_status(self):
        self.run_cmd("room-add", "R")
        self.run_cmd("room-state", "R", "photographed")
        self.assertEqual(self.run_cmd("status", "--room", "R")[0]["state"], "photographed")
        self.run_cmd("room-state", "R", "bogus", ok=False)

    def test_pick_method_override(self):
        self.run_cmd("room-add", "Garage")
        self.run_cmd("profile-set", "q2_piles", "freeze")
        self.run_cmd("profile-set", "q8_win", "calm")
        r = self.run_cmd("pick-method")
        self.assertEqual(r["ranked"][0]["method"], "adhd_low_energy")
        self.run_cmd("profile-set", "q8_win", "workspace", "--room", "Garage")
        self.run_cmd("profile-set", "q2_piles", "dive", "--room", "Garage")
        r = self.run_cmd("pick-method", "--room", "Garage")
        self.assertEqual(r["ranked"][0]["method"], "five_s")

    def test_export_is_text(self):
        self.run_cmd("room-add", "R")
        self.run_cmd("item-add", "R", "radio", "--spot", "shelf")
        s = self.run_cmd("export", "R")
        self.assertIn("radio", s); self.assertIn("(unconfirmed)", s)

    def test_rooms_import_is_idempotent_and_keeps_state(self):
        seed = json.load(open(os.path.join(HERE, "tests", "example-house.json")))
        self.assertEqual(len(seed), 3)
        self.assertEqual(self.run_cmd("rooms-import", stdin=json.dumps(seed))["added"], 3)
        self.run_cmd("room-state", "garage", "planned")
        r = self.run_cmd("rooms-import", stdin=json.dumps(seed))
        self.assertEqual((r["added"], r["updated"]), (0, 3))
        st = {x["room"]: x for x in self.run_cmd("status")}
        self.assertEqual(len(st), 3)
        self.assertEqual(st["garage"]["state"], "planned")
        self.assertEqual({x["state"] for k, x in st.items() if k != "garage"}, {"new"})
        self.assertEqual((st["playroom (floor 2)"]["floor"], st["playroom (floor 2)"]["plan_room_id"]), (2, "play_room"))
        self.assertEqual({x["floor"] for k, x in st.items() if k != "playroom (floor 2)"}, {1})
        self.assertEqual((st["garage"]["width_m"], st["garage"]["length_m"], st["garage"]["slug"]), (6.1, 6.7, "garage"))

    def test_old_store_gets_room_columns(self):
        import sqlite3
        db = self.env["ROOMORG_DB"]
        c = sqlite3.connect(db)
        c.execute("CREATE TABLE rooms(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, state TEXT NOT NULL DEFAULT 'new', goal TEXT, approach TEXT, notes TEXT, updated TEXT)")
        c.execute("INSERT INTO rooms(name) VALUES('old room')"); c.commit(); c.close()
        self.assertEqual(self.run_cmd("status")[0]["floor"], None)

    def test_next_question_walks_house_then_skips(self):
        self.run_cmd("room-add", "R")
        q = self.run_cmd("next-question")
        self.assertEqual((q["next"]["key"], q["answered"]), ("who_lives", 0))
        self.run_cmd("profile-set", "who_lives", "two adults and a dog")
        self.run_cmd("profile-set", "matters_most", "skipped")
        q = self.run_cmd("next-question")
        self.assertEqual((q["next"]["key"], q["answered"], q["skipped"]), ("time_energy", 1, ["matters_most"]))
        for k in ("time_energy", "budget_cap", "room_order"):
            self.run_cmd("profile-set", k, "x")
        q = self.run_cmd("next-question")
        self.assertEqual(q["next"]["key"], "q1_energy"); self.assertIn("daily10", q["next"]["choices"])
        self.run_cmd("profile-set", "q1_energy", "bogus", ok=False)  # a method answer must be a real choice
        self.run_cmd("profile-set", "q1_energy", "skipped")
        self.assertEqual(self.run_cmd("next-question")["next"]["key"], "q2_piles")
        # a skipped answer scores nothing in pick-method
        self.assertEqual(self.run_cmd("pick-method")["ranked"], [])

    def test_next_question_for_a_room(self):
        self.run_cmd("room-add", "R")
        self.assertEqual(self.run_cmd("next-question", "--room", "R")["next"]["key"], "room_permanent")
        self.run_cmd("room-set", "R", "--goal", "calm")
        self.run_cmd("profile-set", "room_permanent", "shelves", "--room", "R")
        for k in ("room_spots", "room_careful", "room_users", "room_history"):
            self.run_cmd("profile-set", k, "done", "--room", "R")
        q = self.run_cmd("next-question", "--room", "R")
        self.assertTrue(q["done"]); self.assertIsNone(q["next"])  # goal already set counts as answered
        self.run_cmd("next-question", "--room", "nope", ok=False)


if __name__ == "__main__":
    unittest.main()
