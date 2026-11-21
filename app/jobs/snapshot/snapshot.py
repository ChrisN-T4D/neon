#!/usr/bin/env python3
"""Daily snapshots of the work in progress in your git repos. No LLM, no network.

usage: snapshot.py run [--repo PATH]... [--dry-run] [--json] [--config-json JSON]
       snapshot.py status
       snapshot.py log REPO [-n N]

WHAT IT DOES. For each repo in snapshot-repos.json it records the working tree as ONE commit on a side ref, refs/snapshots/daily:
the files as they are right now (tracked changes, deletions, and new files that git does not ignore), minus the held-back files below.
The commit's parent is the previous snapshot, so `git log refs/snapshots/daily` is a day-by-day history and `git diff A B` between two of
them is "what changed that day". A repo whose files did not change since the last snapshot gets no commit.

WHAT IT NEVER DOES. It never touches your branch, your index (staged changes stay staged), the stash, hooks, or any file: the snapshot is
built in a scratch index (GIT_INDEX_FILE) with plumbing commands only. It never pushes. refs/snapshots/* is not a branch, so a normal push
(or a Railway deploy from a pushed branch) never carries it. Only repos named in the config are touched.

WHAT IS HELD BACK (a new or changed file that matches is left out of the snapshot; a tracked file keeps its last committed content).
Each is reported by PATH and REASON, never by content:
  secrets     .env files, keys and certificates, token/secret/credential/password files (source code with such a name is fine), ~/.ssh-like dirs,
              and files whose CONTENT contains a private key, API-key shape, or a URL with a password
  students    student-data folders (Grading, students, submissions, rosters, gradebook, Nextcloud...) and Word/PDF/Excel/zip files, which could be student work
  size        over max_file_bytes (default 5 MB)
  clutter     .bak-*, .before-*, *.orig, caches, logs, databases, node_modules and the repo's own per-config `exclude` patterns
Config: snapshot-repos.json (per repo: path, optional `only` = record just these places (everything else untouched and unreported), optional `exclude` patterns, optional `allow` patterns that lift the loose secret-name rule, the
content scan and the office-file rule for those paths).

Restore a file from a snapshot:  git -C REPO restore --source=refs/snapshots/daily -- path/to/file   (a linked worktree's ref is refs/snapshots/daily-<its folder name>)
"""
import argparse, datetime, fnmatch, json, os, re, subprocess, sys, tempfile

HOME = os.path.expanduser("~")
HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, "snapshot-repos.json")
LOG = os.path.join(HOME, ".local/state/neon/snapshots.jsonl")
REF = "refs/snapshots/daily"
ZERO = "0" * 40
EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"
AUTHOR = {"GIT_AUTHOR_NAME": "neon snapshot", "GIT_AUTHOR_EMAIL": "snapshot@neon.invalid", "GIT_COMMITTER_NAME": "neon snapshot", "GIT_COMMITTER_EMAIL": "snapshot@neon.invalid"}


class GitError(Exception):
    pass


def git(repo, *args, env=None, input=None, check=True):
    e = {**os.environ, "GIT_OPTIONAL_LOCKS": "0", "GIT_TERMINAL_PROMPT": "0", "LC_ALL": "C", **(env or {})}
    p = subprocess.run(["git", "-C", repo, *args], input=input, capture_output=True, env=e, timeout=240)
    if check and p.returncode:
        raise GitError(f"git {args[0]} failed: {p.stderr.decode(errors='replace').strip()[:300]}")
    return p.stdout if check else p


def lines0(b):
    return [x.decode("utf-8", "surrogateescape") for x in b.split(b"\0") if x]


# ---- what is held back -------------------------------------------------------------------------------------------------------------
SOURCE_EXT = re.compile(r"\.(mjs|cjs|js|jsx|ts|tsx|py|sh|md|rst|html|css|scss|vue|go|rs|java|kt|c|h|cpp|rb|php|sql|service|timer|patch|diff)$", re.I)
OFFICE_EXT = re.compile(r"\.(docx?|dotx?|pdf|xlsx?|xlsm|pptx?|zip|7z|rar|tar|tgz|gz)$", re.I)
ENV_TEMPLATE = re.compile(r"^\.env\.(example|sample|template|dist)$", re.I)
SECRET_NAME = re.compile(r"^(\.env(\..*)?|.*\.env|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.kdbx|id_[a-z0-9_]+|\.netrc|\.git-credentials|\.npmrc|\.pypirc|auth\.json|\.claude\.json|.*\.token|.*\.token\.env)$", re.I)
SECRET_LOOSE = re.compile(r"(token|secret|credential|password|passwd|api[-_]?key)", re.I)
SECRET_DIR = re.compile(r"(^|/)(\.ssh|\.gnupg|\.aws|\.kube|\.docker)(/|$)|(^|/)\.config/(gh|rclone|lab-secrets|neon)(/|$)")
STUDENT_DIR = re.compile(r"(^|/)(Grading|students?|student[-_ ]?(work|files|data)|submissions?|rosters?|gradebook|Nextcloud|batch-grader-backups)(/|$)", re.I)
STUDENT_NAME = re.compile(r"(roster|gradebook)", re.I)
CLUTTER_DIR = re.compile(r"(^|/)(node_modules|__pycache__|\.venv|venv|\.pytest_cache|\.mypy_cache)(/|$)")
CLUTTER_NAME = re.compile(r"(\.pyc|\.bak|\.bak-.*|\.before-.*|\.orig|\.rej|\.swp|\.swo|~|\.log|\.pid|\.sqlite3?|\.db)$", re.I)

CONTENT_SECRET = [
    (re.compile(rb"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----"), "a private key"),
    (re.compile(rb"\bsk-[A-Za-z0-9_-]{20,}"), "an API key (sk-...)"),
    (re.compile(rb"\bgh[pousr]_[A-Za-z0-9]{30,}"), "a GitHub token"),
    (re.compile(rb"\bgithub_pat_[A-Za-z0-9_]{30,}"), "a GitHub token"),
    (re.compile(rb"\bglpat-[A-Za-z0-9_-]{20,}"), "a GitLab token"),
    (re.compile(rb"\bxox[abprs]-[A-Za-z0-9-]{10,}"), "a Slack token"),
    (re.compile(rb"\bAKIA[0-9A-Z]{16}\b"), "an AWS access key id"),
    (re.compile(rb"\b[a-z][a-z0-9+.-]*://[^\s:@/]+:[^\s@/]{6,}@[A-Za-z0-9.-]+"), "a URL with a password"),
]
CONFIG_EXT = re.compile(r"\.(ya?ml|json|ini|conf|cfg|toml|properties|env|xml|txt|service|timer)$", re.I)
# In a config file a secret is usually written unquoted (jwt_secret: abc123...), so the key may carry a prefix and the value need not be quoted.
ASSIGN_LOOSE = re.compile(rb"(?im)^[ \t\-]*[\w.-]*(?:password|passwd|secret|api[_-]?key|token)[\w.-]*[\"']?[ \t]*[:=][ \t]*[\"']?([A-Za-z0-9+/_=.-]{20,})")
ASSIGN = re.compile(rb"(?i)(?:password|passwd|secret|api[_-]?key|token)[\"']?\s*[:=]\s*[\"']([A-Za-z0-9+/_=.-]{20,})[\"']")
PLACEHOLDER = re.compile(rb"(?i)example|sample|test|fake|dummy|placeholder|synthetic|changeme|your[-_]|xxxx|\*\*\*|process\.env|os\.environ|getenv|<[a-z_ -]+>")
MAX_SCAN = 1_000_000


def content_reason(data, loose=False):
    if b"\0" in data[:8192]:
        return None  # binary: not scanned
    for rx, why in CONTENT_SECRET:
        if rx.search(data):
            return f"contains {why}"
    for m in (ASSIGN_LOOSE if loose else ASSIGN).finditer(data):
        v = m.group(1)
        line = data[max(0, data.rfind(b"\n", 0, m.start()) + 1): (data.find(b"\n", m.end()) if data.find(b"\n", m.end()) >= 0 else len(data))]
        if re.search(rb"[A-Za-z]", v) and re.search(rb"[0-9]", v) and not PLACEHOLDER.search(line):
            return "contains a hard-coded secret value"
    return None


def pat_match(path, pat):
    if pat.endswith("/"):
        return path.startswith(pat) or f"/{pat}" in f"/{path}"
    return fnmatch.fnmatch(path, pat) or fnmatch.fnmatch(os.path.basename(path), pat)


def name_reason(path, cfg):
    """Why this path is held back by its NAME or place alone, or None. cfg: {'exclude': [...], 'allow': [...]}."""
    base, allowed = os.path.basename(path), any(pat_match(path, p) for p in cfg.get("allow", []))
    source = bool(SOURCE_EXT.search(base))
    if any(pat_match(path, p) for p in cfg.get("exclude", [])):
        return "clutter: excluded by this repo's config"
    if CLUTTER_DIR.search(path) or CLUTTER_NAME.search(base):
        return "clutter: backup, cache, log or database file"
    if (SECRET_NAME.match(base) and not ENV_TEMPLATE.match(base)) or SECRET_DIR.search(path):
        return "secret: a key, certificate or credentials file"
    if not allowed and not source and SECRET_LOOSE.search(base):
        return "secret: the file name says token, secret, credential or password"
    if not allowed and not source and (STUDENT_DIR.search(path) or STUDENT_NAME.search(base)):
        return "student data: a student-data folder or file name"
    if not allowed and OFFICE_EXT.search(base):
        return "student data: a document, spreadsheet or archive file could be student work"
    return None


# ---- one repo ----------------------------------------------------------------------------------------------------------------------
def expand(p):
    return os.path.realpath(os.path.expanduser(p))


def ref_for(repo):
    """The snapshot ref for this working tree. A linked worktree shares its refs with the main repo, so each gets its own name."""
    gd = os.path.realpath(os.path.join(repo, git(repo, "rev-parse", "--git-dir").decode().strip()))
    cd = os.path.realpath(os.path.join(repo, git(repo, "rev-parse", "--git-common-dir").decode().strip()))
    return REF if gd == cd else f"{REF}-{re.sub(r'[^A-Za-z0-9._-]', '_', os.path.basename(repo))}"


def snapshot_repo(rcfg, max_bytes, dry=False, now=None):
    repo = expand(rcfg["path"])
    out = {"repo": repo.replace(HOME, "~"), "status": "unchanged", "held_back": [], "files": 0, "added": 0, "deleted": 0}
    now = now or datetime.datetime.now()
    try:
        if not os.path.isdir(repo):
            raise GitError("the folder does not exist")
        top = git(repo, "rev-parse", "--show-toplevel").decode().strip()
        if os.path.realpath(top) != repo:
            raise GitError(f"not the top of a git repository (top is {top})")
        p = git(repo, "rev-parse", "--verify", "-q", "HEAD", check=False)
        head = p.stdout.decode().strip() if p.returncode == 0 else None
        branch = (git(repo, "symbolic-ref", "--short", "-q", "HEAD", check=False).stdout.decode().strip()) or "(detached)"
        ref = ref_for(repo)
        out["ref"] = ref
        p = git(repo, "rev-parse", "--verify", "-q", f"{ref}^{{commit}}", check=False)
        prev = p.stdout.decode().strip() if p.returncode == 0 else None
        out["branch"] = branch

        cands = sorted(set(lines0(git(repo, "ls-files", "-z", "-c", "-o", "--exclude-standard"))))
        tracked = set(lines0(git(repo, "ls-files", "-z", "-c")))
        changed_tracked = set(lines0(git(repo, "diff-index", "--name-only", "-z", "HEAD"))) if head else set(tracked)
        keep, held = [], []
        for path in cands:
            if path.endswith("/"):
                continue  # a nested repository: not ours to record
            if rcfg.get("only") and not any(pat_match(path, o) for o in rcfg["only"]):
                continue  # this repo records only the listed places; the rest is neither recorded nor reported
            full = os.path.join(repo, path)
            is_changed = path in changed_tracked or path not in tracked
            if os.path.isdir(full) and not os.path.islink(full):
                continue
            reason = name_reason(path, rcfg)
            if not reason and is_changed and os.path.lexists(full) and not os.path.islink(full):
                try:
                    size = os.path.getsize(full)
                except OSError:
                    size = 0
                if size > max_bytes:
                    reason = f"size: {size // 1_000_000} MB is over the {max_bytes // 1_000_000} MB limit"
                elif not any(pat_match(path, a) for a in rcfg.get("allow", [])) and size <= MAX_SCAN:
                    try:
                        with open(full, "rb") as fh:
                            reason = content_reason(fh.read(), loose=bool(CONFIG_EXT.search(path)))
                        reason = f"secret: {reason}" if reason else None
                    except OSError:
                        reason = None
            if reason:
                if is_changed:
                    held.append({"path": path, "reason": reason})
            else:
                keep.append(path)
        out["clutter"] = sum(1 for h in held if h["reason"].startswith("clutter"))
        held = [h for h in held if not h["reason"].startswith("clutter")]
        out["held_back"] = held  # secrets, student data and oversized files, by path and reason; backups, caches and excluded files are only counted
        if dry:
            n = len([x for x in keep if x in changed_tracked or x not in tracked])
            out.update(status="would-commit" if n else "unchanged", files=n, would_include=[x for x in keep if x in changed_tracked or x not in tracked])
            return out

        tmp = tempfile.mkdtemp(prefix="snapshot-idx-")
        idx = os.path.join(tmp, "index")
        env = {"GIT_INDEX_FILE": idx}
        try:
            if head:
                git(repo, "read-tree", head, env=env)
            git(repo, "update-index", "--add", "--remove", "-z", "--stdin", env=env, input=b"\0".join(k.encode("utf-8", "surrogateescape") for k in keep) + b"\0" if keep else b"")
            tree = git(repo, "write-tree", env=env).decode().strip()
        finally:
            for f in os.listdir(tmp):
                os.unlink(os.path.join(tmp, f))
            os.rmdir(tmp)
        base_tree = git(repo, "rev-parse", f"{prev}^{{tree}}").decode().strip() if prev else (git(repo, "rev-parse", f"{head}^{{tree}}").decode().strip() if head else EMPTY_TREE)
        if tree == base_tree:
            return out
        names = git(repo, "diff-tree", "-r", "--name-status", "-z", base_tree, tree).split(b"\0")
        ns = [(names[i].decode(), names[i + 1].decode("utf-8", "surrogateescape")) for i in range(0, len(names) - 1, 2) if names[i]]
        nums = git(repo, "diff-tree", "-r", "--numstat", "-z", base_tree, tree).decode("utf-8", "surrogateescape").split("\0")
        add = dele = 0
        for row in nums:
            parts = row.split("\t")
            if len(parts) >= 3:
                add += int(parts[0]) if parts[0].isdigit() else 0
                dele += int(parts[1]) if parts[1].isdigit() else 0
        short = git(repo, "rev-parse", "--short", head).decode().strip() if head else "no commits yet"
        msg = [f"Daily snapshot {now:%Y-%m-%d %H:%M} ({os.path.basename(repo)})", "",
               f"Branch {branch} at {short}. This records the working tree as it was; nothing was staged, committed or changed on the branch.",
               f"Changed since the previous {'snapshot' if prev else 'commit'}: {len(ns)} file(s), +{add} -{dele}", ""]
        msg += [f"  {s} {pth}" for s, pth in ns[:60]] + ([f"  ... and {len(ns) - 60} more"] if len(ns) > 60 else [])
        if held or out["clutter"]:
            msg += ["", f"Held back, not in this snapshot ({len(held)} that matter" + (f", and {out['clutter']} backup, cache, log or excluded files not listed" if out["clutter"] else "") + "):"]
            msg += [f"  {h['path']}  ({h['reason']})" for h in held[:40]] + ([f"  ... and {len(held) - 40} more"] if len(held) > 40 else [])
        parent = prev or head
        new = git(repo, "commit-tree", tree, *(["-p", parent] if parent else []), env=AUTHOR, input="\n".join(msg).encode("utf-8", "surrogateescape")).decode().strip()
        git(repo, "update-ref", "-m", "daily snapshot", ref, new, prev or ZERO)
        out.update(status="committed", commit=new[:10], files=len(ns), added=add, deleted=dele)
        return out
    except (GitError, subprocess.TimeoutExpired, OSError) as e:
        out.update(status="error", error=str(e)[:300])
        return out


def load_config(path=CONFIG, text=None):
    """The repo list: a file, or (from Neon's Settings > Schedules) the same JSON given on the command line."""
    if text is not None:
        cfg = json.loads(text)
    else:
        with open(path) as fh:
            cfg = json.load(fh)
    cfg.setdefault("max_file_bytes", 5_000_000)
    return cfg


def run(repos=None, dry=False, cfg_path=CONFIG, log=True, cfg_text=None):
    cfg = load_config(cfg_path, cfg_text)
    chosen = [r for r in cfg["repos"] if not repos or expand(r["path"]) in {expand(x) for x in repos}]
    res = [snapshot_repo(r, cfg["max_file_bytes"], dry=dry) for r in chosen]
    summary = {"at": datetime.datetime.now().isoformat(timespec="seconds"), "dry_run": dry, "repos": res,
               "errors": [r for r in res if r["status"] == "error"], "held_back": sum(len(r["held_back"]) for r in res)}
    if log and not dry:
        os.makedirs(os.path.dirname(LOG), exist_ok=True)
        with open(LOG, "a") as f:
            f.write(json.dumps({"at": summary["at"], "repos": [{k: r.get(k) for k in ("repo", "status", "commit", "files", "added", "deleted")} | {"held_back": len(r["held_back"]), "clutter": r.get("clutter", 0)} for r in res]}) + "\n")
    return summary


def human(s):
    rows = []
    for r in s["repos"]:
        st = r["status"]
        line = {"committed": f"snapshot {r.get('commit')}: {r['files']} file(s) +{r['added']} -{r['deleted']}", "unchanged": "no changes since the last snapshot",
                "would-commit": f"would snapshot {r['files']} changed file(s)", "error": f"ERROR {r.get('error')}"}[st]
        rows.append(f"{r['repo']:<34} {r.get('branch', ''):<26} {line}" + (f"  [{r['clutter']} backup/cache files left out]" if r.get("clutter") else ""))
        for h in r["held_back"]:
            rows.append(f"    held back: {h['path']}  ({h['reason']})")
    return "\n".join(rows)


def cmd_status():
    cfg = load_config()
    for r in cfg["repos"]:
        repo = expand(r["path"])
        try:
            p = git(repo, "log", "-1", "--format=%h %cd", "--date=format:%Y-%m-%d %H:%M", ref_for(repo), check=False)
            last = p.stdout.decode().strip() if p.returncode == 0 and p.stdout else "never"
            dirty = len(git(repo, "status", "--porcelain", check=False).stdout.decode().splitlines())
            print(f"{r['path']:<34} last snapshot: {last:<24} files differing from HEAD now: {dirty}")
        except Exception as e:
            print(f"{r['path']:<34} ERROR {e}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run"); r.add_argument("--repo", action="append"); r.add_argument("--dry-run", action="store_true"); r.add_argument("--json", action="store_true"); r.add_argument("--config-json")
    sub.add_parser("status")
    lg = sub.add_parser("log"); lg.add_argument("repo"); lg.add_argument("-n", type=int, default=10)
    a = ap.parse_args(argv)
    if a.cmd == "run":
        s = run(a.repo, a.dry_run, cfg_text=a.config_json)
        print(json.dumps(s) if a.json else human(s))
        return 1 if s["errors"] else 0
    if a.cmd == "status":
        cmd_status(); return 0
    if a.cmd == "log":
        repo = expand(a.repo)
        sys.stdout.write(subprocess.run(["git", "-C", repo, "log", f"-{a.n}", "--stat", "--format=%n%h  %cd  %s", "--date=format:%Y-%m-%d %H:%M", ref_for(repo)], capture_output=True, text=True).stdout)
        return 0


if __name__ == "__main__":
    sys.exit(main())
