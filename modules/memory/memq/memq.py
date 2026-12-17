#!/usr/bin/env python3
"""memq: propose / review / supersede pipeline for the lab memory vault (git repo of Markdown notes).

Agents only `propose`; a curator runs `approve` or `reject`. Approval moves the note into its scope
directory, retires anything it supersedes, commits, and reindexes QMD. The curator can also file a new note
directly (Neon's distill job does) or keep every waiting one at once.

  memq propose --scope project:my-app --title "..." --agent claude [--kind fact] [--supersedes path]
               [--sources a,b] [--stale-after 2027-01-01] [--tier0 --summary "one line"] < body.md
  memq list | show ID | approve ID [--path rel/path.md] | reject ID [reason]
  memq stale [--days N]        notes past stale_after (or due within N days)
  memq snapshot --profile code [--project my-app] [--budget 4000]    Tier 0 AGENTS.md text
  memq check                   frontmatter lint across the vault

Env: MEMQ_VAULT (default ~/cursor-memory), MEMQ_REINDEX (shell command run after a commit).
"""
import argparse, datetime, json, os, re, subprocess, sys

VAULT = os.path.expanduser(os.environ.get("MEMQ_VAULT", "~/cursor-memory"))
REINDEX = os.environ.get("MEMQ_REINDEX", "")
INBOX, REJECTED, ARCHIVE = ".inbox", ".rejected", ".archive"  # dot dirs: QMD does not index them
KINDS = {"fact", "rule", "procedure", "pointer", "decision", "constraint"}
PALACE_SLUG = re.compile(r"^[a-z0-9][a-z0-9-]{0,59}$")
SECRET = re.compile(r"(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|"
                    r"(?i:(password|passwd|secret|token|api[_-]?key)\s*[:=]\s*['\"]?[A-Za-z0-9/+_-]{12,}))")
NEVER_INDEX = ("student", "grades", "roster")  # scope names that must not enter the shared vault
# One folder inside the vault: nothing that climbs out ("..") or lands in a hidden or reserved ("_", ".") directory.
SCOPE_PART = re.compile(r"[A-Za-z0-9][A-Za-z0-9._ -]{0,79}")


class MemqError(Exception):
    pass


def today():
    return datetime.date.today().isoformat()


def parse(text):
    """Flat frontmatter: `key: value`, lists as `[a, b]`. Returns (meta, body)."""
    m = re.match(r"---\r?\n(.*?)\r?\n---\r?\n?(.*)", text, re.S)
    if not m:
        return {}, text
    meta = {}
    for line in m.group(1).splitlines():
        k, _, v = line.partition(":")
        v = v.strip()
        if v.startswith("[") and v.endswith("]"):
            v = [x.strip() for x in v[1:-1].split(",") if x.strip()]
        elif v.lower() in ("true", "false"):
            v = v.lower() == "true"
        meta[k.strip()] = v
    return meta, m.group(2)


def dump(meta, body):
    out = []
    for k, v in meta.items():
        if isinstance(v, list):
            v = "[" + ", ".join(v) + "]"
        elif isinstance(v, bool):
            v = "true" if v else "false"
        out.append(f"{k}: {v}")
    nl = "\r\n" if "\r\n" in body else "\n"  # keep a CRLF note CRLF
    return "---" + nl + nl.join(out) + nl + "---" + nl + body.lstrip("\r\n")


def scope_dir(scope):
    if scope == "global":
        return "_global"
    kind, _, name = scope.partition(":")
    if kind in ("profile", "project") and all(SCOPE_PART.fullmatch(part) for part in name.split("/")):
        return f"_profiles/{name}" if kind == "profile" else name
    raise MemqError(f"bad scope '{scope}' (use global, profile:<name>, project:<name>)")


def slug(s):
    return re.sub(r"[^a-z0-9]+", "-", s.lower()).strip("-")[:60] or "note"


# Notes filed without review live in a "_filed" folder inside their scope, so search can rank them apart from the rest.
FILED = "_filed"


def filed_path(dest):
    return f"{os.path.dirname(dest)}/{FILED}/{os.path.basename(dest)}"


def git(*a):
    return subprocess.run(["git", "-C", VAULT, *a], check=True, capture_output=True, text=True).stdout


def commit(msg, *paths):
    # only the paths this command touched, so unrelated uncommitted edits in the vault are never swept in;
    # drop paths git has never seen (a proposal created and removed between commits)
    paths = [p for p in paths if os.path.exists(os.path.join(VAULT, p)) or git("ls-files", "--", p).strip()]
    tracked = [p for p in paths if git("ls-files", "--", p).strip()]
    if tracked:
        git("add", "-u", "--", *tracked)  # tracked-but-gitignored notes (lab/library-staging) refuse `add -A`
    fresh = [p for p in paths if p not in tracked and os.path.exists(os.path.join(VAULT, p))]
    if fresh:
        git("add", "-A", "--", *fresh)
    if git("status", "--porcelain", "--", *paths).strip():
        git("commit", "-q", "-m", msg, "--", *paths)
    if REINDEX:
        subprocess.run(REINDEX, shell=True, check=False)


def notes():
    for root, dirs, files in os.walk(VAULT):
        dirs[:] = [d for d in dirs if not d.startswith(".")]
        for f in files:
            if f.endswith(".md"):
                p = os.path.join(root, f)
                yield os.path.relpath(p, VAULT), p


def read(rel):
    with open(os.path.join(VAULT, rel), encoding="utf-8", errors="surrogateescape", newline="") as fh:
        return parse(fh.read())


def write(rel, meta, body):
    p = os.path.join(VAULT, rel)
    os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, "w", encoding="utf-8", errors="surrogateescape", newline="") as fh:
        fh.write(dump(meta, body))


def _clean_palace_slug(val, field):
    if val is None or val == "":
        return None
    s = str(val).strip().lower()
    if not PALACE_SLUG.match(s):
        raise MemqError(f"bad {field} '{val}' (use lowercase letters, digits and hyphens)")
    return s


def palace_taxonomy():
    """Read the palace wing/room taxonomy from /vault/_palace/<wing>/<room>.md."""
    root = os.path.join(VAULT, "_palace")
    by_wing = {}
    all_rooms = set()
    if os.path.isdir(root):
        for wing in sorted(os.listdir(root)):
            wdir = os.path.join(root, wing)
            if wing.startswith(".") or not os.path.isdir(wdir) or not PALACE_SLUG.match(wing):
                continue
            rooms = []
            for fname in sorted(os.listdir(wdir)):
                if not fname.endswith(".md") or fname.startswith("."):
                    continue
                room = fname[:-3]
                if not PALACE_SLUG.match(room):
                    continue
                title, summary = room, ""
                try:
                    with open(os.path.join(wdir, fname), encoding="utf-8", errors="replace") as fh:
                        lines = [l.strip() for l in fh.read().splitlines()]
                    for i, line in enumerate(lines):
                        if line.startswith("# "):
                            title = line[2:].strip()
                            for nxt in lines[i + 1:]:
                                if not nxt:
                                    continue
                                if nxt.startswith("#") or nxt.startswith("-"):
                                    break
                                summary = nxt[:240]
                                break
                            break
                except OSError:
                    pass
                rooms.append({"room": room, "title": title, "summary": summary})
                all_rooms.add(room)
            if rooms:
                by_wing[wing] = rooms
    return {"wings": sorted(by_wing.keys()), "rooms": sorted(all_rooms), "by_wing": by_wing}


def _one_line(value):
    return " ".join(str(value).split())  # a newline inside a frontmatter value would add keys of its own


def _new_note(scope, title, agent, body, kind, supersedes, sources, stale_after, tier0, summary, wing, room):
    """The checks every new note passes, whether it waits for review or is filed directly. Returns (meta, body)."""
    body = (body or "").strip()
    if not body:
        raise MemqError("empty body")
    title = _one_line(title)
    if SECRET.search(body) or SECRET.search(title):
        raise MemqError("refused: looks like it contains a secret. Store a pointer to where it lives, never the value.")
    scope_dir(scope)
    if any(w in scope.lower() for w in NEVER_INDEX):
        raise MemqError("refused: student/roster data stays out of the shared vault")
    if kind not in KINDS:
        raise MemqError(f"kind must be one of {sorted(KINDS)}")
    if supersedes and not os.path.exists(os.path.join(VAULT, supersedes)):
        raise MemqError(f"supersedes target not found: {supersedes}")
    if tier0 and not summary:
        raise MemqError("tier0 needs a one-line summary")
    clean_wing = _clean_palace_slug(wing, "wing")
    clean_room = _clean_palace_slug(room, "room")
    meta = {"title": title, "scope": scope, "kind": kind, "status": "proposed", "proposed_by": _one_line(agent),
            "proposed_on": today()}
    if supersedes: meta["supersedes"] = supersedes
    if sources: meta["sources"] = [_one_line(x) for x in (sources.split(",") if isinstance(sources, str) else sources)]
    if stale_after: meta["stale_after"] = _one_line(stale_after)
    if tier0: meta["tier0"] = True
    if summary: meta["summary"] = _one_line(summary)
    if clean_wing: meta["wing"] = clean_wing
    if clean_room: meta["room"] = clean_room
    return meta, body + "\n"


def propose_note(scope, title, agent, body, kind="fact", supersedes=None, sources=None, stale_after=None,
                 tier0=False, summary=None, wing=None, room=None):
    """Write a proposal into .inbox and return its id. Raises MemqError on anything refused."""
    meta, body = _new_note(scope, title, agent, body, kind, supersedes, sources, stale_after, tier0, summary, wing, room)
    pid = f"{datetime.datetime.now():%Y%m%d-%H%M%S}-{slug(meta['title'])[:30]}"
    write(f"{INBOX}/{pid}.md", meta, body)
    return pid


def file_note(scope, title, agent, body, kind="fact", sources=None, stale_after=None, summary=None, wing=None, room=None):
    """Curator action: put a new note straight into the vault, already approved. It only ever adds: no supersedes, no
    tier0, and a note of that name in the scope, reviewed or filed, is left alone. Returns (path, written)."""
    meta, body = _new_note(scope, title, agent, body, kind, None, sources, stale_after, False, summary, wing, room)
    reviewed = f"{scope_dir(scope)}/{slug(meta['title'])}.md"
    dest = filed_path(reviewed)
    for there in (reviewed, dest):
        if os.path.exists(os.path.join(VAULT, there)):
            return there, False
    meta.update(status="active", approved_on=today())
    write(dest, meta, body)
    commit(f"memory: file {meta['title']}", dest)
    return dest, True


def cmd_propose(a):
    print(propose_note(a.scope, a.title, a.agent, sys.stdin.read(), a.kind, a.supersedes, a.sources,
                       a.stale_after, a.tier0, a.summary, a.wing, a.room))


def inbox():
    d = os.path.join(VAULT, INBOX)
    return sorted(f[:-3] for f in os.listdir(d) if f.endswith(".md")) if os.path.isdir(d) else []


def cmd_list(a):
    for pid in inbox():
        m, _ = read(f"{INBOX}/{pid}.md")
        print(f"{pid}  [{m.get('scope')}] {m.get('title')}  by {m.get('proposed_by')}"
              + (f"  supersedes {m['supersedes']}" if m.get("supersedes") else ""))
    if not inbox():
        print("inbox empty")


def cmd_show(a):
    print(open(os.path.join(VAULT, INBOX, a.id + ".md"), encoding="utf-8", errors="replace").read())
    m, _ = read(f"{INBOX}/{a.id}.md")
    if m.get("supersedes"):
        print("\n--- would retire:", m["supersedes"])


def _approve(pid, path=None):
    """Move one proposal into place, without committing. Returns (destination, meta, paths to commit)."""
    rel_in = f"{INBOX}/{pid}.md"
    if not os.path.exists(os.path.join(VAULT, rel_in)):
        raise MemqError(f"no such proposal: {pid} (see: memq list)")
    meta, body = read(rel_in)
    dest = path or f"{scope_dir(meta['scope'])}/{slug(meta['title'])}.md"
    for there in (dest, filed_path(dest)):  # replacing a note (same title) is what supersedes is for
        if os.path.exists(os.path.join(VAULT, there)) and there != meta.get("supersedes"):
            raise MemqError(f"{there} exists; pick --path or propose with --supersedes {there}")
    meta.update(status="active", approved_on=today())
    old = meta.get("supersedes")
    if old:
        om, ob = read(old)
        om.update(status="superseded", superseded_by=dest, superseded_on=today())
        write(f"{ARCHIVE}/{old}", om, ob)
        os.remove(os.path.join(VAULT, old))
    write(dest, meta, body)
    os.remove(os.path.join(VAULT, rel_in))
    return dest, meta, [dest, rel_in, *([old, f"{ARCHIVE}/{old}"] if old else [])]


def cmd_approve(a):
    dest, meta, paths = _approve(a.id, a.path)
    old = meta.get("supersedes")
    commit(f"memory: approve {meta['title']}" + (f" (supersedes {old})" if old else ""), *paths)
    print("approved ->", dest)


def keep_all():
    """Curator action: approve every waiting proposal in one commit. One that cannot be filed stays waiting."""
    kept, left, touched = 0, [], []
    for pid in inbox():
        title = pid
        try:
            title = read(f"{INBOX}/{pid}.md")[0].get("title") or pid
            _dest, _meta, paths = _approve(pid)
        except Exception as e:  # a clashing or hand-edited proposal must not stop the rest
            left.append({"id": pid, "title": str(title), "reason": str(e)[:160]})
            continue
        kept += 1
        touched += paths
    if touched:
        commit(f"memory: keep {kept} waiting note(s)", *touched)
    return {"kept": kept, "left": left}


def cmd_reject(a):
    rel_in = f"{INBOX}/{a.id}.md"
    if not os.path.exists(os.path.join(VAULT, rel_in)):
        sys.exit(f"no such proposal: {a.id} (see: memq list)")
    meta, body = read(rel_in)
    meta.update(status="rejected", rejected_on=today(), reject_reason=a.reason or "")
    write(f"{REJECTED}/{a.id}.md", meta, body)
    os.remove(os.path.join(VAULT, rel_in))
    commit(f"memory: reject {meta['title']}", f"{INBOX}/{a.id}.md", f"{REJECTED}/{a.id}.md")
    print("rejected")


# Which memory profile a project's notes belong to (used when migrating old notes in): your own map, kept in the vault as
# _profiles/map.json, e.g. {"profiles": {"code": ["my-app", "website"], "home": ["homeassistant"]}, "multi": {"course-site": ["code", "teaching"]},
# "prefixes": {"lab/course-docs/": ["teaching"]}, "migrateSkip": ["teaching"]}. Without it every project is "unassigned".
def _profile_map():
    try:
        with open(os.path.join(VAULT, "_profiles", "map.json")) as f:
            m = json.load(f)
        return m if isinstance(m, dict) else {}
    except (OSError, ValueError):
        return {}


def _map_part(key, kind):
    v = _profile_map().get(key)
    return v if isinstance(v, kind) else kind()


def migrate_skip():
    """Folders never migrated automatically (student or canary material: by hand, local-only). _global always."""
    return {"_global", *[x for x in _map_part("migrateSkip", list) if isinstance(x, str)]}


def profile_of(top, rel=""):
    for prefix, profiles in _map_part("prefixes", dict).items():
        if rel.startswith(prefix):
            return list(profiles)
    multi = _map_part("multi", dict)
    if top in multi:
        return list(multi[top])
    return [p for p, tops in _map_part("profiles", dict).items() if top in tops] or ["unassigned"]


def dirty_paths():
    return {l[3:].strip('"') for l in git("status", "--porcelain").splitlines()}


def cmd_migrate(a):
    """Add minimal frontmatter to legacy notes (body untouched). Dry run unless --apply."""
    dirty, done, skipped = dirty_paths(), [], []
    for rel, _ in sorted(notes()):
        top = rel.split("/")[0]
        if "/" not in rel or top in migrate_skip() or rel.startswith("_"):
            continue
        meta, body = read(rel)
        if meta:
            continue
        if rel in dirty:
            skipped.append(rel); continue
        title = next((l.lstrip("# ").strip() for l in body.splitlines() if l.startswith("#")), os.path.splitext(os.path.basename(rel))[0])
        new = {"title": title.replace(":", " -"), "scope": f"project:{top}", "profile": profile_of(top, rel), "kind": "context",
               "status": "active", "migrated_on": today()}
        done.append((rel, new))
        if a.apply:
            write(rel, new, body)
    for rel, m in done:
        print(f"{rel:60} {','.join(m['profile'])}")
    print(f"{len(done)} notes {'migrated' if a.apply else 'would be migrated'}; skipped (uncommitted edits): {skipped or 'none'}; "
          f"left alone: {sorted(migrate_skip())}")
    if a.apply and done:
        commit(f"memory: add frontmatter to {len(done)} legacy notes", *[r for r, _ in done])


def cmd_retire(a):
    """Curator action: take a note out of circulation (moved to .archive, which QMD does not index)."""
    if not os.path.exists(os.path.join(VAULT, a.path)):
        sys.exit(f"no such note: {a.path}")
    meta, body = read(a.path)
    if not meta:
        meta = {"title": os.path.splitext(os.path.basename(a.path))[0], "scope": f"project:{a.path.split('/')[0]}"}
    meta.update(status="retired", retired_on=today(), retire_reason=a.reason)
    write(f"{ARCHIVE}/{a.path}", meta, body)
    os.remove(os.path.join(VAULT, a.path))
    commit(f"memory: retire {a.path} ({a.reason})", a.path, f"{ARCHIVE}/{a.path}")
    print("retired ->", f"{ARCHIVE}/{a.path}")


def cmd_stale(a):
    limit = (datetime.date.today() + datetime.timedelta(days=a.days)).isoformat()
    for rel, _ in notes():
        m, _b = read(rel)
        if m.get("status") == "active" and m.get("stale_after") and str(m["stale_after"]) <= limit:
            print(f"{m['stale_after']}  {rel}")


def cmd_check(a):
    bad = 0
    for rel, _ in notes():
        m, _b = read(rel)
        if not m:
            continue  # legacy note without frontmatter; tolerated until migrated
        for need in ("title", "scope", "status"):
            if need not in m:
                print(f"{rel}: missing {need}"); bad += 1
        if m.get("status") == "active" and m.get("supersedes") and not os.path.exists(os.path.join(VAULT, ARCHIVE, m["supersedes"])):
            print(f"{rel}: supersedes missing file"); bad += 1
    print("ok" if not bad else f"{bad} problem(s)")


def cmd_snapshot(a):
    want = ["global", f"profile:{a.profile}"] + ([f"project:{a.project}"] if a.project else [])
    lines = [f"# Lab memory snapshot: {a.profile}" + (f" / {a.project}" if a.project else ""),
             f"Generated {today()} from the vault. Ask the memory MCP (search) for more; do not guess.", ""]
    for scope in want:
        picked = []
        for rel, _ in notes():
            m, _b = read(rel)
            if m.get("scope") == scope and m.get("status") == "active" and m.get("tier0") is True:
                picked.append((rel, m))
        if picked:
            lines.append(f"## {scope}")
            for rel, m in sorted(picked):
                lines.append(f"- {m.get('summary') or m['title']} ({rel})")
            lines.append("")
    out = "\n".join(lines)
    if len(out) > a.budget:
        sys.exit(f"snapshot is {len(out)} chars, over budget {a.budget}: demote some notes from tier0")
    print(out)


def main():
    p = argparse.ArgumentParser(prog="memq")
    s = p.add_subparsers(dest="cmd", required=True)
    x = s.add_parser("propose")
    x.add_argument("--scope", required=True); x.add_argument("--title", required=True)
    x.add_argument("--agent", required=True); x.add_argument("--kind", default="fact")
    x.add_argument("--supersedes"); x.add_argument("--sources"); x.add_argument("--stale-after")
    x.add_argument("--tier0", action="store_true"); x.add_argument("--summary")
    x.add_argument("--wing"); x.add_argument("--room")
    x.set_defaults(f=cmd_propose)
    s.add_parser("list").set_defaults(f=cmd_list)
    x = s.add_parser("show"); x.add_argument("id"); x.set_defaults(f=cmd_show)
    x = s.add_parser("approve"); x.add_argument("id"); x.add_argument("--path"); x.set_defaults(f=cmd_approve)
    x = s.add_parser("reject"); x.add_argument("id"); x.add_argument("reason", nargs="?"); x.set_defaults(f=cmd_reject)
    x = s.add_parser("stale"); x.add_argument("--days", type=int, default=0); x.set_defaults(f=cmd_stale)
    x = s.add_parser("retire"); x.add_argument("path"); x.add_argument("reason"); x.set_defaults(f=cmd_retire)
    s.add_parser("check").set_defaults(f=cmd_check)
    x = s.add_parser("migrate"); x.add_argument("--apply", action="store_true"); x.set_defaults(f=cmd_migrate)
    x = s.add_parser("snapshot")
    x.add_argument("--profile", required=True); x.add_argument("--project")
    x.add_argument("--budget", type=int, default=4000); x.set_defaults(f=cmd_snapshot)
    a = p.parse_args()
    try:
        a.f(a)
    except MemqError as e:
        sys.exit(str(e))


if __name__ == "__main__":
    main()
