#!/usr/bin/python3 -I
"""Neon Nextcloud fetch: lets Neon get a file out of Nextcloud into its own workspace without asking the owner to copy it.

Neon's Nextcloud tools can list and read plain text, but cannot download an archive (.zip, .imscc, .pdf, ...). This host-side job fills that gap.
  Neon writes   ~/neon/workspace/requests/nextcloud/inbox/<name>.txt   (one Nextcloud path per line; '#' lines ignored)
  this job runs (systemd path unit neon-nextcloud-fetch.path fires when the inbox is not empty), downloads with the host's rclone login
  (the credentials never enter the workspace), checks each file, and publishes it under  ~/neon/workspace/nextcloud/<same path>
  then moves the request to  .../requests/nextcloud/done/<name>.request.txt  and writes  <name>.result.txt  beside it.

Walls (fail closed, all checked here, not trusted from the request):
  * Only root-level FILES and the folders in ALLOW_TOP (+ names in ~/.config/neon-fetch/allow.txt) can be fetched.
  * Student data and secrets never: DENY_SEGMENTS in any path position, DENY_PATTERN on any file name, plus ~/.config/neon-fetch/deny.txt.
  * Limits: 40 lines per request, 4 GiB per request, 3 GiB per file, at least 8 GiB of disk must stay free.
  * Downloads go to a staging folder OUTSIDE the workspace; a file is published only after it passed the size and (for archives) zip check.
  * Symlinks are never followed: not in the inbox, not in the destination, not in the staged tree. Download only: nothing is ever deleted or uploaded.
Run by hand:  python3 -I ~/neon/tools/nextcloud-fetch.py   (processes whatever is in the inbox, then exits)
"""
import errno, fcntl, json, os, re, shutil, stat, subprocess, sys, time, zipfile
from pathlib import Path

HOME = Path(os.environ.get("HOME") or Path.home())
WS = HOME / "neon" / "workspace"
INBOX, DONE, DEST = WS / "requests/nextcloud/inbox", WS / "requests/nextcloud/done", WS / "nextcloud"
STAGE_ROOT = HOME / "neon" / ".fetch-stage"  # same filesystem as the workspace (the final move is a rename), but outside it: Neon cannot see or touch it
CONF = HOME / ".config" / "neon-fetch"
REMOTE = "ncorca:"
RCLONE = shutil.which("rclone") or str(HOME / ".local" / "bin" / "rclone")  # systemd services do not have ~/.local/bin on PATH

MAX_LINES, MAX_REQUEST_BYTES, MAX_FILE_BYTES, MIN_FREE_AFTER, MAX_LISTED = 40, 4 * 2**30, 3 * 2**30, 8 * 2**30, 5000
ALLOW_TOP = {"documents", "presentations", "templates", "zotero"}
# Built-in generic walls. Personal folder names are NOT kept here: put them, one per line, in ~/.config/neon-fetch/deny.txt (also applied, never weaker).
DENY_SEGMENTS = {"grading", "student datasets", "hermes", "filebrowser", "photos", "uploads", "backup-keys", ".ssh", ".git"}
DENY_PATTERN = re.compile(r"(submission|gradebook|roster|password|secret|token|\.env\b|id_rsa|\.pem$|\.key$)", re.I)
ZIPLIKE = (".zip", ".imscc")


class Refuse(Exception):
    pass


def conf_lines(name):
    try:
        return {l.strip().lower() for l in (CONF / name).read_text().splitlines() if l.strip() and not l.lstrip().startswith("#")}
    except OSError:
        return set()


def rclone(*args, timeout=3600):
    p = subprocess.run([RCLONE, *args], capture_output=True, text=True, timeout=timeout)
    err = "\n".join(l for l in p.stderr.splitlines() if "include and --exclude" not in l)
    return p.returncode, p.stdout, err


def parse_line(raw, deny):
    s = raw.strip()
    if not s or s.startswith("#"):
        return None
    if len(s) > 300 or re.search(r"[\x00-\x1f\\]", s):
        raise Refuse("path has control characters, a backslash, or is too long")
    parts = s.strip("/").split("/")
    if any(p in ("", ".", "..") for p in parts):
        raise Refuse("path has empty, '.' or '..' segments")
    if any(p.lower() in deny for p in parts):
        raise Refuse("that folder is student data or a secret: not available to Neon's workspace")
    if any(DENY_PATTERN.search(p) for p in parts):
        raise Refuse("the name looks like student data or a secret")
    return parts


def check_dest(parts):
    """No symlink anywhere on the way into the workspace destination."""
    cur = DEST
    if DEST.is_symlink():
        raise Refuse("destination root is a symlink")
    for p in parts[:-1]:
        cur = cur / p
        if cur.is_symlink():
            raise Refuse("destination contains a symlink")


def fetch_one(parts, allow, deny, stage):
    path = "/".join(parts)
    code, out, err = rclone("lsjson", "--stat", REMOTE + path)
    if code != 0:
        raise Refuse("not found in Nextcloud" if "not found" in err.lower() else "could not stat it: " + err.strip()[-200:])
    meta = json.loads(out)
    isdir = bool(meta.get("IsDir"))
    if (isdir or len(parts) > 1) and parts[0].lower() not in allow:  # root-level FILES are fine; anything inside a folder needs the folder on the list
        raise Refuse("this top-level folder is not on the fetch allow-list (ask the owner to add it to ~/.config/neon-fetch/allow.txt)")
    filters = []  # rclone refuses filters on a single-file request; a file's own path was already checked against the deny list
    if isdir:
        filters = ["--ignore-case"]
        for seg in sorted(deny):
            filters += ["--filter", f"- **/{seg}/**", "--filter", f"- {seg}/**"]
    code, out, err = rclone("size", "--json", REMOTE + path, *filters)
    if code != 0:
        raise Refuse("could not size it: " + err.strip()[-200:])
    size = json.loads(out)
    total, count = int(size["bytes"]), int(size["count"])
    if isdir:
        code, out, err = rclone("lsf", "-R", "--files-only", REMOTE + path, *filters)
        names = out.splitlines()
        if len(names) > MAX_LISTED:
            raise Refuse(f"folder has more than {MAX_LISTED} files")
        for n in names:
            if DENY_PATTERN.search(n):
                raise Refuse("a file inside looks like student data or a secret: " + n[:80])
    if total > MAX_REQUEST_BYTES:
        raise Refuse(f"{total / 2**30:.1f} GiB is over the 4 GiB per-request limit")
    if not isdir and total > MAX_FILE_BYTES:
        raise Refuse(f"{total / 2**30:.1f} GiB is over the 3 GiB per-file limit")
    DEST.mkdir(parents=True, exist_ok=True)
    free = shutil.disk_usage(DEST).free
    if free - total < MIN_FREE_AFTER:
        raise Refuse(f"disk would drop below 8 GiB free ({free / 2**30:.1f} GiB free now)")
    check_dest(parts)

    target = stage / "payload"
    shutil.rmtree(target, ignore_errors=True)
    args = ["copy" if isdir else "copyto", REMOTE + path, str(target), "--checksum", *filters]
    if isdir:
        args += ["--max-size", str(MAX_FILE_BYTES)]  # --max-size is a filter too, so rclone refuses it for a single file (its size was checked above)
    code, out, err = rclone(*args, timeout=7200)
    if code != 0:
        raise Refuse("download failed: " + err.strip()[-300:])

    files = []
    if isdir:
        for root, dirs, fs in os.walk(target, followlinks=False):
            for d in dirs:
                if os.path.islink(os.path.join(root, d)):
                    raise Refuse("staged tree contains a symlink")
            for f in fs:
                files.append(Path(root) / f)
    else:
        files = [target]
    got = 0
    for f in files:
        if f.is_symlink() or not f.is_file():
            raise Refuse("staged item is not a regular file")
        got += f.stat().st_size
        if f.name.lower().endswith(ZIPLIKE):
            try:
                with zipfile.ZipFile(f) as z:
                    bad = z.testzip()
                    if bad:
                        raise Refuse(f"zip check failed ({f.name}: first bad entry {bad[:60]})")
            except zipfile.BadZipFile:
                raise Refuse(f"{f.name} is not a valid zip")
    if got != total:
        raise Refuse(f"size mismatch: Nextcloud says {total} bytes, downloaded {got}")

    published = []
    for f in files:
        rel = [] if not isdir else list(f.relative_to(target).parts)
        dparts = parts + rel
        check_dest(dparts)
        out_path = DEST.joinpath(*dparts)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        if out_path.is_symlink():
            raise Refuse("destination file is a symlink")
        os.replace(f, out_path)
        published.append(out_path)
    return f"nextcloud/{path}", len(published), got


def read_request(p):
    fd = os.open(p, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_size > 16384:
            raise Refuse("request is not a small regular text file")
        return os.read(fd, 16384).decode("utf-8", "replace")
    finally:
        os.close(fd)


def write_new(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    with os.fdopen(fd, "w") as fh:
        fh.write(text)


def process_request(entry, allow, deny):
    name = entry.name
    results, ok = [], True
    try:
        age = time.time() - entry.lstat().st_mtime  # the path unit fires the moment the file appears: let the writer finish first
        if age < 2:
            time.sleep(2 - age)
        if not re.fullmatch(r"[A-Za-z0-9._-]{1,80}\.txt", name):
            raise Refuse("request file name must be letters, digits, . _ - and end in .txt")
        lines = read_request(entry).splitlines()
        wanted = [l for l in lines if l.strip() and not l.lstrip().startswith("#")]
        if len(wanted) > MAX_LINES:
            raise Refuse(f"more than {MAX_LINES} paths in one request")
        for raw in lines:
            try:
                parts = parse_line(raw, deny)
                if parts is None:
                    continue
                stage = STAGE_ROOT / f"{os.getpid()}"
                stage.mkdir(parents=True, exist_ok=True)
                dest, n, size = fetch_one(parts, allow, deny, stage)
                results.append(f"OK       {'/'.join(parts)}  ->  {dest}  ({n} file{'s' if n != 1 else ''}, {size / 2**20:.1f} MiB, size and zip checks passed)")
            except Refuse as e:
                ok = False
                results.append(f"REFUSED  {raw.strip()[:200]}: {e}")
            except subprocess.TimeoutExpired:
                ok = False
                results.append(f"FAILED   {raw.strip()[:200]}: timed out")
            finally:
                shutil.rmtree(STAGE_ROOT / f"{os.getpid()}", ignore_errors=True)
        if not results:
            results.append("EMPTY    no paths in the request")
    except (Refuse, OSError) as e:
        ok = False
        results.append(f"REFUSED  request: {e}")
    stem = re.sub(r"[^A-Za-z0-9._-]", "_", name)[:80].removesuffix(".txt")
    stamp = time.strftime("%Y%m%d-%H%M%S")
    results.append(f"finished {time.strftime('%Y-%m-%d %H:%M:%S %Z')}  ({'all ok' if ok else 'some paths were not fetched'})")
    write_new(DONE / f"{stem}-{stamp}.result.txt", "\n".join(results) + "\n")
    try:
        if entry.is_symlink():
            entry.unlink()
        else:
            os.replace(entry, DONE / f"{stem}-{stamp}.request.txt")
    except OSError:
        entry.unlink(missing_ok=True)


def main():
    STAGE_ROOT.mkdir(parents=True, exist_ok=True)
    lock = open(STAGE_ROOT / "run.lock", "w")
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        return 0  # another run is working; it will take everything in the inbox
    allow = ALLOW_TOP | conf_lines("allow.txt")
    deny = DENY_SEGMENTS | conf_lines("deny.txt")
    for _ in range(5):  # a request that arrives mid-run is picked up on the next pass
        if INBOX.is_symlink() or DONE.is_symlink() or not INBOX.is_dir() or not DONE.is_dir():
            print("inbox/done folders missing or symlinked: refusing", file=sys.stderr)
            return 1
        entries = sorted(INBOX.iterdir())
        if not entries:
            break
        for e in entries:
            process_request(e, allow, deny)
    return 0


if __name__ == "__main__":
    sys.exit(main())
