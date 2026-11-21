"""Tests for snapshot.py with real temporary git repos. Run from this folder: python3 -m unittest test_snapshot -v
Everything is synthetic; the 'secrets' below are made-up strings. The important tests are the invariants: a snapshot must never change the
branch, the index (staged changes), the stash, the working files, or any lock file."""
import hashlib, json, os, pathlib, shutil, subprocess, sys, tempfile, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import snapshot as sn

ENV = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@t", "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@t", "LC_ALL": "C"}


def sh(repo, *args, input=None):
    p = subprocess.run(["git", "-C", repo, *args], capture_output=True, env=ENV, input=input)
    assert p.returncode == 0, p.stderr.decode()
    return p.stdout.decode()


def write(repo, rel, text="x\n", mode=None):
    p = os.path.join(repo, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "wb") as fh:
        fh.write(text if isinstance(text, bytes) else text.encode())
    if mode:
        os.chmod(p, mode)
    return p


def tree_files(repo, ref=sn.REF):
    return {x for x in sh(repo, "ls-tree", "-r", "--name-only", ref).split("\n") if x}


def show(repo, rel, ref=sn.REF):
    return sh(repo, "show", f"{ref}:{rel}")


def work_hashes(repo):
    out = {}
    for root, dirs, files in os.walk(repo):
        dirs[:] = [d for d in dirs if d != ".git"]
        for f in files:
            p = os.path.join(root, f)
            out[os.path.relpath(p, repo)] = hashlib.sha1(os.readlink(p).encode() if os.path.islink(p) else pathlib.Path(p).read_bytes()).hexdigest()
    return out


class Base(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="snaptest-")
        self.repo = os.path.realpath(os.path.join(self.d, "repo"))
        os.makedirs(self.repo)
        sh(self.repo, "init", "-q", "-b", "main")
        self.addCleanup(shutil.rmtree, self.d, True)

    def commit_all(self, msg="base"):
        sh(self.repo, "add", "-A"); sh(self.repo, "commit", "-q", "-m", msg)

    def snap(self, **cfg):
        return sn.snapshot_repo({"path": self.repo, **cfg}, cfg.pop("max_bytes", 5_000_000) if False else 5_000_000)

    def ref(self):
        p = subprocess.run(["git", "-C", self.repo, "rev-parse", "-q", "--verify", sn.REF], capture_output=True, text=True)
        return p.stdout.strip() or None


class Invariants(Base):
    def test_never_changes_branch_index_stash_worktree_or_locks(self):
        write(self.repo, "a.txt", "one\n"); write(self.repo, "b.txt", "two\n"); self.commit_all()
        write(self.repo, "a.txt", "one changed\n")
        os.remove(os.path.join(self.repo, "b.txt"))
        write(self.repo, "c.txt", "new untracked\n")
        write(self.repo, "d.txt", "staged version\n"); sh(self.repo, "add", "d.txt"); write(self.repo, "d.txt", "staged version\nplus unstaged edit\n")
        pathlib.Path(self.repo, ".git", "index.lock").write_text("held by another git process")
        before = dict(head=sh(self.repo, "rev-parse", "HEAD"), status=sh(self.repo, "status", "--porcelain"), index=pathlib.Path(self.repo, ".git/index").read_bytes(),
                      stash=sh(self.repo, "stash", "list"), branches=sh(self.repo, "branch", "-a"), refs=sh(self.repo, "for-each-ref", "--format=%(refname)"),
                      work=work_hashes(self.repo), reflog=sh(self.repo, "reflog", "show", "main"), cached=sh(self.repo, "diff", "--cached"))
        r = self.snap()
        self.assertEqual(r["status"], "committed", r)
        self.assertEqual(sh(self.repo, "rev-parse", "HEAD"), before["head"])
        self.assertEqual(sh(self.repo, "status", "--porcelain"), before["status"])
        self.assertEqual(pathlib.Path(self.repo, ".git/index").read_bytes(), before["index"], "the real index is byte-for-byte the same")
        self.assertEqual(sh(self.repo, "diff", "--cached"), before["cached"], "what was staged is still staged, unchanged")
        self.assertEqual(sh(self.repo, "stash", "list"), before["stash"])
        self.assertEqual(sh(self.repo, "branch", "-a"), before["branches"])
        self.assertEqual(sh(self.repo, "reflog", "show", "main"), before["reflog"])
        self.assertEqual(work_hashes(self.repo), before["work"], "no working file changed")
        self.assertTrue(os.path.exists(os.path.join(self.repo, ".git", "index.lock")), "another process's lock is left alone, and does not stop the snapshot")
        self.assertEqual(sorted(set(sh(self.repo, "for-each-ref", "--format=%(refname)").split()) - set(before["refs"].split())), [sn.REF], "the only new ref is the snapshot ref")

    def test_snapshot_holds_the_working_state_not_the_staged_one(self):
        write(self.repo, "a.txt", "one\n"); write(self.repo, "b.txt", "two\n"); self.commit_all()
        write(self.repo, "a.txt", "one changed\n"); os.remove(os.path.join(self.repo, "b.txt")); write(self.repo, "c.txt", "new untracked\n")
        write(self.repo, "d.txt", "staged version\n"); sh(self.repo, "add", "d.txt"); write(self.repo, "d.txt", "staged version\nplus unstaged edit\n")
        r = self.snap()
        self.assertEqual((r["status"], r["files"]), ("committed", 4), r)
        self.assertEqual(tree_files(self.repo), {"a.txt", "c.txt", "d.txt"})
        self.assertEqual(show(self.repo, "a.txt"), "one changed\n"); self.assertEqual(show(self.repo, "d.txt"), "staged version\nplus unstaged edit\n")

    def test_the_chain_starts_at_head_then_follows_the_previous_snapshot_and_no_change_means_no_commit(self):
        write(self.repo, "a.txt", "1\n"); self.commit_all(); head = sh(self.repo, "rev-parse", "HEAD").strip()
        self.assertEqual(self.snap()["status"], "unchanged", "a clean repo needs no snapshot"); self.assertIsNone(self.ref())
        write(self.repo, "a.txt", "2\n"); r1 = self.snap(); s1 = self.ref()
        self.assertEqual(sh(self.repo, "rev-parse", f"{s1}^").strip(), head)
        self.assertEqual(self.snap()["status"], "unchanged"); self.assertEqual(self.ref(), s1, "same files, same ref")
        write(self.repo, "a.txt", "3\n"); self.snap(); s2 = self.ref()
        self.assertNotEqual(s2, s1); self.assertEqual(sh(self.repo, "rev-parse", f"{s2}^").strip(), s1)
        self.assertEqual(sh(self.repo, "diff", "--stat", s1, s2).count("a.txt"), 1, "a diff between two snapshots is what changed")
        self.assertEqual(sh(self.repo, "log", "-1", "--format=%an", s2).strip(), "neon snapshot")

    def test_a_repo_with_no_commits_yet_gets_a_root_snapshot(self):
        write(self.repo, "a.txt", "1\n")
        r = self.snap(); self.assertEqual(r["status"], "committed", r)
        self.assertEqual(sh(self.repo, "rev-list", "--parents", "-n", "1", sn.REF).split(), [self.ref()], "no parent")
        self.assertEqual(self.snap()["status"], "unchanged")

    def test_dry_run_creates_nothing(self):
        write(self.repo, "a.txt", "1\n")
        r = sn.snapshot_repo({"path": self.repo}, 5_000_000, dry=True)
        self.assertEqual((r["status"], r["files"]), ("would-commit", 1)); self.assertIsNone(self.ref())
        self.assertEqual(sh(self.repo, "count-objects").split()[0], "0", "not even a loose object was written")

    def test_ignored_files_and_nested_repos_are_not_recorded_and_symlinks_stay_links(self):
        write(self.repo, ".gitignore", "data/\n*.sqlite\n"); write(self.repo, "keep.txt", "k\n"); os.symlink("/etc/hostname", os.path.join(self.repo, "link")); self.commit_all("base")
        write(self.repo, "data/students.csv", "n\n"); write(self.repo, "a.sqlite", "db")
        inner = os.path.join(self.repo, "inner"); os.makedirs(inner); sh(inner, "init", "-q"); write(inner, "z.txt", "z\n")
        write(self.repo, "keep.txt", "k2\n"); os.symlink("/etc/hostname", os.path.join(self.repo, "link2"))
        r = self.snap(); self.assertEqual(r["status"], "committed", r)
        self.assertFalse({"data/students.csv", "a.sqlite"} & tree_files(self.repo)); self.assertFalse(any(f.startswith("inner") for f in tree_files(self.repo)), "a nested repository is not ours to record")
        self.assertEqual(sh(self.repo, "ls-tree", sn.REF, "link2").split()[0], "120000"); self.assertEqual(show(self.repo, "link2"), "/etc/hostname", "a symlink is stored as a link, not as the file it points at")

    def test_names_with_spaces_unicode_and_the_executable_bit_survive(self):
        write(self.repo, "dir with space/fé.sh", "#!/bin/sh\n", mode=0o755); write(self.repo, "weird\nname.txt", "w\n")
        r = self.snap(); self.assertEqual(r["status"], "committed", r)
        self.assertIn("dir with space/fé.sh", sh(self.repo, "-c", "core.quotepath=off", "ls-tree", "-r", "--name-only", sn.REF))
        self.assertEqual(sh(self.repo, "ls-tree", "-r", sn.REF).count("100755"), 1)


class HeldBack(Base):
    def run_held(self, files, **cfg):
        for rel, text in files.items():
            write(self.repo, rel, text)
        r = sn.snapshot_repo({"path": self.repo, **cfg}, cfg.get("_max", 5_000_000))
        return r, {h["path"]: h["reason"] for h in r["held_back"]}, (tree_files(self.repo) if self.ref() else set())

    def test_secret_student_clutter_office_and_size_rules(self):
        files = {".env": "A=1\n", ".env.example": "A=\n", "id_rsa": "k", "id_rsa.pub": "pub", "server.pem": "p", "my_token.txt": "t", "api_key.json": "{}", "credentials.json": "{}",
                 "src/token-store.mjs": "export const x = 1\n", "src/credentials.py": "x = 1\n", "notes.md": "ok\n",
                 "Grading/x.txt": "student", "Grading/tool.py": "print(1)\n", "submissions/a.txt": "s", "paper.docx": "doc", "report.pdf": "pdf", "roster.csv": "n\n",
                 "old.py.bak-2026": "b", "a.before-edit": "b", "x.orig": "o", "__pycache__/m.pyc": "c", "node_modules/p/i.js": "j", "run.log": "l", "data.db": "d",
                 ".ssh/config": "h", ".aws/credentials": "a", "keep.py": "print(2)\n"}
        r, held, tree = self.run_held(files)
        for p in (".env", "id_rsa", "server.pem", "my_token.txt", "api_key.json", "credentials.json", "Grading/x.txt", "submissions/a.txt", "paper.docx", "report.pdf", "roster.csv", ".ssh/config", ".aws/credentials"):
            self.assertIn(p, held, f"{p} should be held back"); self.assertNotIn(p, tree)
        clutter = ("old.py.bak-2026", "a.before-edit", "x.orig", "__pycache__/m.pyc", "node_modules/p/i.js", "run.log", "data.db")
        for p in clutter:
            self.assertNotIn(p, tree, f"{p} is clutter"); self.assertNotIn(p, held, "clutter is counted, not listed")
        self.assertEqual(r["clutter"], len(clutter))
        for p in (".env.example", "id_rsa.pub", "src/token-store.mjs", "src/credentials.py", "notes.md", "Grading/tool.py", "keep.py"):
            self.assertNotIn(p, held, f"{p} is fine"); self.assertIn(p, tree)
        self.assertTrue(held[".env"].startswith("secret") and held["paper.docx"].startswith("student"))

    def test_size_limit(self):
        write(self.repo, "small.txt", "ok\n"); write(self.repo, "big.bin", "x" * 3000)
        r = sn.snapshot_repo({"path": self.repo}, 2000)
        self.assertEqual(r["status"], "committed", r); self.assertEqual([h["path"] for h in r["held_back"]], ["big.bin"]); self.assertTrue(r["held_back"][0]["reason"].startswith("size"))
        self.assertEqual(tree_files(self.repo), {"small.txt"})
        write(self.repo, "big2.bin", "y" * 3000)
        r = sn.snapshot_repo({"path": self.repo}, 2000)
        self.assertEqual(sorted(h["path"] for h in r["held_back"]), ["big.bin", "big2.bin"], "a file that is still too big is reported again, so it is never silently forgotten")
        self.assertEqual(r["status"], "unchanged")

    def test_content_scan_holds_back_real_looking_secrets_and_never_repeats_them(self):
        secrets = {"BEGINKEY": "-----BEGIN RSA " + "PRIVATE KEY-----\nMIIBOgIBAAJBAK\n", "URLPW": "db = 'https://admin:" + "hunter2zzz@db.example.net/app'\n", "ASSIGN": 'password = "' + 'Ab3dEf6hIj9kLm2nOp5qRs' + '"\n',
                   "SKKEY": "k = '" + "sk-" + "abcdefghijklmnopqrstuvwx1234'\n", "GHTOK": "t = '" + "ghp_" + "a1b2c3d4e5" * 4 + "'\n", "AWSKEY": "id = " + "AKIA" + "ABCDEFGHIJKLMNOP\n"}
        ok = {"fine1.py": 'token = os.environ["TOKEN"]\n', "fine2.py": 'token = "example-token-0123456789abcd"\n', "fine3.js": "const t = process.env.TOKEN_VALUE_1234567890\n", "fine4.txt": "just words about passwords\n"}
        r, held, tree = self.run_held({f"{k.lower()}.cfg": v for k, v in secrets.items()} | ok)
        for k in secrets:
            self.assertIn(f"{k.lower()}.cfg", held, k); self.assertTrue(held[f"{k.lower()}.cfg"].startswith("secret: contains"))
        for p in ok:
            self.assertIn(p, tree, f"{p} is not a secret")
        blob = json.dumps(r) + sh(self.repo, "log", "-1", "--format=%B", sn.REF)
        for needle in ("MIIBOgIBAAJBAK", "hunter2zzz", "Ab3dEf6hIj9kLm2nOp5qRs", "sk-" + "abcdefghijklmnopqrstuvwx1234", "AKIA" + "ABCDEFGHIJKLMNOP"):
            self.assertNotIn(needle, blob, "a secret value must never appear in the report or the commit message")

    def test_a_tracked_file_that_gains_a_secret_keeps_its_committed_content(self):
        write(self.repo, "app.py", "key = None\n"); self.commit_all()
        write(self.repo, "app.py", "key = '" + "sk-" + "abcdefghijklmnopqrstuvwx1234'\n"); write(self.repo, "other.py", "x = 1\n")
        r = sn.snapshot_repo({"path": self.repo}, 5_000_000)
        self.assertEqual([h["path"] for h in r["held_back"]], ["app.py"]); self.assertEqual(show(self.repo, "app.py"), "key = None\n"); self.assertIn("other.py", tree_files(self.repo))

    def test_unchanged_tracked_files_are_not_reported_even_if_their_name_looks_held(self):
        write(self.repo, "build.log", "l\n"); write(self.repo, "paper.docx", "d"); write(self.repo, "a.py", "1\n"); self.commit_all()
        write(self.repo, "a.py", "2\n")
        r = sn.snapshot_repo({"path": self.repo}, 5_000_000)
        self.assertEqual(r["held_back"], []); self.assertEqual(r["files"], 1)

    def test_config_exclude_and_allow(self):
        r, held, tree = self.run_held({"notes/plan.docx": "d", "work/.tmp-1/a.txt": "t", "stage/x.txt": "s", "keep.txt": "k\n", "creds.py": "x = 1\n", "notes/my_token_notes.txt": "n\n"},
                                      exclude=["work/", "stage/*.txt"], allow=["notes/*"])
        self.assertIn("notes/plan.docx", tree); self.assertIn("notes/my_token_notes.txt", tree)
        self.assertNotIn("work/.tmp-1/a.txt", tree); self.assertNotIn("stage/x.txt", tree); self.assertIn("keep.txt", tree); self.assertEqual(r["clutter"], 2, "excluded files are counted as left out")

    def test_allow_does_not_lift_env_files_or_keys(self):
        r, held, tree = self.run_held({"notes/.env": "A=1\n", "notes/id_rsa": "k"}, allow=["notes/*"])
        self.assertEqual(set(held), {"notes/.env", "notes/id_rsa"})

    def test_message_lists_changes_and_held_back_paths_only(self):
        write(self.repo, "a.py", "1\n"); self.commit_all()
        write(self.repo, "a.py", "2\n"); write(self.repo, "new.py", "n\n"); write(self.repo, ".env", "SECRET_VALUE_ABC=1\n")
        sn.snapshot_repo({"path": self.repo}, 5_000_000)
        m = sh(self.repo, "log", "-1", "--format=%B", sn.REF)
        self.assertIn("Daily snapshot", m); self.assertIn("M a.py", m); self.assertIn("A new.py", m); self.assertIn("Held back", m); self.assertIn(".env", m)
        self.assertNotIn("SECRET_VALUE_ABC", m); self.assertIn("nothing was staged, committed or changed on the branch", m)


class Scope(Base):
    def test_only_records_just_the_listed_places_and_says_nothing_about_the_rest(self):
        for rel in ("plans/a.md", "src/b.py", "memory/dump.txt", "knowledge/finance.md", "notes.md"):
            write(self.repo, rel, "x\n")
        r = sn.snapshot_repo({"path": self.repo, "only": ["plans/", "src/"]}, 5_000_000)
        self.assertEqual(tree_files(self.repo), {"plans/a.md", "src/b.py"}); self.assertEqual((r["files"], r["held_back"], r["clutter"]), (2, [], 0))
        self.assertNotIn("finance", sh(self.repo, "log", "-1", "--format=%B", sn.REF), "what is outside `only` is not even named in the commit")

    def test_unquoted_secrets_in_config_files_are_caught_but_ordinary_config_is_not(self):
        key = "jwt_secret: " + "Zk3pQ9vLm2Xr8Tn5Wb7Yc4Hd6"
        r, held = None, None
        write(self.repo, "auth/configuration.yml", f"server:\n  port: 9091\nidentity:\n  {key}\n"); write(self.repo, "auth/plain.yml", "server:\n  port: 9091\n  name: authelia-main-instance\n")
        write(self.repo, "svc.env.txt", "API_TOKEN=" + "Qw8Er5Ty2Ui9Op3As6Df1Gh\n"); write(self.repo, "ok.txt", "token_limit: 100000\npassword_policy: strict-enforced-everywhere\n")
        r = sn.snapshot_repo({"path": self.repo}, 5_000_000); held = {h["path"] for h in r["held_back"]}
        self.assertEqual(held, {"auth/configuration.yml", "svc.env.txt"}); self.assertEqual(tree_files(self.repo), {"auth/plain.yml", "ok.txt"})
        self.assertNotIn("Zk3pQ9vLm2Xr8Tn5Wb7Yc4Hd6", json.dumps(r))

    def test_the_message_counts_clutter_instead_of_listing_it(self):
        write(self.repo, "a.py", "1\n")
        for i in range(30):
            write(self.repo, f"junk{i}.bak-1", "j\n")
        r = sn.snapshot_repo({"path": self.repo}, 5_000_000); m = sh(self.repo, "log", "-1", "--format=%B", sn.REF)
        self.assertEqual((r["clutter"], r["held_back"]), (30, [])); self.assertIn("30 backup, cache, log or excluded files not listed", m); self.assertNotIn("junk1.bak-1", m)


class Worktrees(Base):
    def test_linked_worktrees_get_their_own_ref_so_snapshots_never_collide(self):
        write(self.repo, "a.txt", "1\n"); self.commit_all()
        wt = os.path.realpath(os.path.join(self.d, "wt-two")); sh(self.repo, "worktree", "add", "-q", "-b", "other", wt)
        write(self.repo, "a.txt", "main change\n"); write(wt, "a.txt", "worktree change\n"); write(wt, "only-in-wt.txt", "w\n")
        m = sn.snapshot_repo({"path": self.repo}, 5_000_000); w = sn.snapshot_repo({"path": wt}, 5_000_000)
        self.assertEqual((m["status"], w["status"]), ("committed", "committed")); self.assertEqual((m["ref"], w["ref"]), (sn.REF, f"{sn.REF}-wt-two"))
        self.assertEqual(show(self.repo, "a.txt"), "main change\n"); self.assertEqual(show(self.repo, "a.txt", f"{sn.REF}-wt-two"), "worktree change\n")
        self.assertIn("only-in-wt.txt", tree_files(self.repo, f"{sn.REF}-wt-two")); self.assertNotIn("only-in-wt.txt", tree_files(self.repo))
        self.assertEqual(sn.snapshot_repo({"path": wt}, 5_000_000)["status"], "unchanged")


class RulesAndRun(unittest.TestCase):
    def test_name_reason_table(self):
        cases = {".env": "secret", ".env.local": "secret", "x/.env.example": None, "a/prod.env": "secret", "k.pem": "secret", "id_ed25519": "secret", "id_ed25519.pub": None, "auth.json": "secret",
                 "src/token-store.mjs": None, "tools/secret_scan.py": None, "config/secrets.yml": "secret", "tokens.json": "secret", "shop/.railway-deploy/project-token": "secret",
                 "docs/Grading/x.md": None, "docs/Grading/x.csv": "student", "grades/roster.csv": "student", "a.docx": "student", "a.xlsx": "student", "backup.zip": "student",
                 "a.py.bak": "clutter", "a.py.bak-20261102": "clutter", "a.js.before-x": "clutter", "pkg/node_modules/x.js": "clutter", ".venv/x.py": "clutter", "readme.md": None, "public/module8.csv": None}
        for path, want in cases.items():
            got = sn.name_reason(path, {})
            self.assertEqual(got.split(":")[0].split()[0] if got else None, want.split()[0] if want else None, path)

    def test_content_reason_ignores_binaries_and_placeholders(self):
        self.assertIsNone(sn.content_reason(b"\x00\x01-----BEGIN RSA " + b"PRIVATE KEY-----"))
        self.assertIsNone(sn.content_reason(b'password = "changeme-changeme-changeme1"'))
        self.assertIsNone(sn.content_reason(b"ordinary text\n" * 100))
        self.assertTrue(sn.content_reason(b"-----BEGIN OPENSSH " + b"PRIVATE KEY-----\nabc"))

    def test_run_continues_after_a_bad_repo_logs_each_run_and_reports_errors(self):
        d = tempfile.mkdtemp(prefix="snaprun-"); self.addCleanup(shutil.rmtree, d, True)
        good = os.path.join(d, "good"); os.makedirs(good); sh(good, "init", "-q", "-b", "main"); write(good, "a.txt", "1\n")
        cfg = os.path.join(d, "c.json"); pathlib.Path(cfg).write_text(json.dumps({"repos": [{"path": os.path.join(d, "missing")}, {"path": good}]}))
        old = sn.LOG; sn.LOG = os.path.join(d, "log", "snapshots.jsonl"); self.addCleanup(setattr, sn, "LOG", old)
        s = sn.run(cfg_path=cfg)
        self.assertEqual([r["status"] for r in s["repos"]], ["error", "committed"]); self.assertEqual(len(s["errors"]), 1)
        line = json.loads(pathlib.Path(sn.LOG).read_text().splitlines()[-1]); self.assertEqual(len(line["repos"]), 2)
        s2 = sn.run(cfg_path=cfg); self.assertEqual([r["status"] for r in s2["repos"]], ["error", "unchanged"])
        only = sn.run(repos=[good], cfg_path=cfg); self.assertEqual(len(only["repos"]), 1)

    def test_a_subfolder_of_a_repo_is_refused_not_snapshotted(self):
        d = tempfile.mkdtemp(prefix="snapsub-"); self.addCleanup(shutil.rmtree, d, True)
        top = os.path.realpath(os.path.join(d, "top")); os.makedirs(os.path.join(top, "sub")); sh(top, "init", "-q"); write(top, "sub/a.txt", "1\n")
        r = sn.snapshot_repo({"path": os.path.join(top, "sub")}, 5_000_000)
        self.assertEqual(r["status"], "error"); self.assertIn("not the top", r["error"])

    def test_the_repo_list_can_come_from_the_command_line_and_defaults_the_size_cap(self):
        d = tempfile.mkdtemp(prefix="snapcli-"); self.addCleanup(shutil.rmtree, d, True)
        good = os.path.join(d, "good"); os.makedirs(good); sh(good, "init", "-q", "-b", "main"); write(good, "a.txt", "1\n")
        old = sn.LOG; sn.LOG = os.path.join(d, "log", "snapshots.jsonl"); self.addCleanup(setattr, sn, "LOG", old)
        cfg = sn.load_config(text=json.dumps({"repos": [{"path": good}]})); self.assertEqual(cfg["max_file_bytes"], 5_000_000)
        s = sn.run(cfg_text=json.dumps({"repos": [{"path": good}]})); self.assertEqual([r["status"] for r in s["repos"]], ["committed"])


if __name__ == "__main__":
    unittest.main()
