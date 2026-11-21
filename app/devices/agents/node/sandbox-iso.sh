#!/bin/sh
# An isolated scratch run, for trying code and experiments. Nothing here can touch anything real:
#   - private mount, process, ipc and hostname namespaces (no root needed); /home, /tmp, /run/user, the Docker socket are hidden
#   - no network at all unless NET=1
#   - only the workspace directory is visible and writable (as /mnt); the system toolchain (python, node, git, gcc) is visible read-only in effect
#   - hard limits: wall time (killed), cpu time, memory, file size. (No process-count limit: RLIMIT_NPROC counts all of the user's processes on the machine.)
# usage: sandbox-iso.sh WORKDIR NET(0|1) SECONDS -- 'shell command'
if [ "$ISO_INNER" != 1 ]; then
  FLAGS="--user --map-root-user --mount --pid --fork --kill-child --ipc --uts"
  [ "$2" = "0" ] && FLAGS="$FLAGS --net"
  ISO_INNER=1 exec unshare $FLAGS "$0" "$@"
fi
unset ISO_INNER
set -e
W=$1; T=$3; shift 3; [ "$1" = "--" ] && shift
mount --make-rprivate /
mount --bind "$W" /mnt   # the workspace appears at /mnt (an existing empty directory; an unprivileged namespace cannot create new top-level ones)
mount -t tmpfs tmpfs /home
mount -t tmpfs tmpfs /tmp
[ -d /run/user ] && mount -t tmpfs tmpfs /run/user
[ -e /run/docker.sock ] && mount --bind /dev/null /run/docker.sock
mount -t proc proc /proc
cd /mnt
export HOME=/mnt TMPDIR=/tmp PATH=/usr/local/bin:/usr/bin:/bin LANG=C.UTF-8
exec timeout --signal=KILL "$T" bash -c 'ulimit -t 300 -v 4194304 -f 512000; exec bash -c "$1"' bash "$1"
