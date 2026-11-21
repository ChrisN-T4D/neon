#!/bin/sh
# Runs a command in a private mount and process namespace (no root needed) where /home, /tmp, /run/user and the Docker socket are
# hidden and /proc shows only this command's processes. Only the paths you list are visible again, at their real locations.
#   sandbox.sh [--cwd DIR] [--keep-home --hide PATH...] (--ro PATH | --rw PATH | --map SRC DST)... -- command args...   (--map: SRC appears at DST, read-write)
# This is what keeps a cloud CLI with a shell from reaching student records, ssh keys, tokens or other services on this machine.
if [ "$SANDBOX_INNER" != 1 ]; then
  SANDBOX_INNER=1 exec unshare --user --map-root-user --mount --pid --fork --kill-child "$0" "$@"
fi
unset SANDBOX_INNER
set -e
CWD=""; KEEP=0; HIDES=""
while :; do
  case "$1" in
    --cwd) CWD=$2; shift 2 ;;
    --keep-home) KEEP=1; shift ;;                 # leave /home visible; hide only the --hide paths
    --hide) HIDES="$HIDES
$2"; shift 2 ;;
    *) break ;;
  esac
done
mount --make-rprivate /
mount -t tmpfs tmpfs /mnt
i=0
while [ "$1" != "--" ]; do
  mode=$1; src=$2; dst=$2; shift 2
  if [ "$mode" = "--map" ]; then dst=$1; shift; mode=--rw; fi
  i=$((i+1))
  if [ -d "$src" ]; then mkdir "/mnt/$i"; else : > "/mnt/$i"; fi
  mount --bind "$src" "/mnt/$i"
  eval "M$i=\$mode; P$i=\$dst"
done
shift
if [ "$KEEP" = 1 ]; then
  # keep the home folder, but make each hidden path look empty (a directory) or absent (a file)
  printf '%s\n' "$HIDES" | while IFS= read -r h; do
    [ -n "$h" ] || continue
    if [ -d "$h" ]; then mount -t tmpfs tmpfs "$h"; elif [ -e "$h" ]; then mount --bind /dev/null "$h"; fi
  done
else
  mount -t tmpfs tmpfs /home
fi
mount -t tmpfs tmpfs /tmp
[ -d /run/user ] && mount -t tmpfs tmpfs /run/user
[ -e /run/docker.sock ] && mount --bind /dev/null /run/docker.sock
mount -t proc proc /proc
j=1
while [ $j -le $i ]; do
  eval "mode=\$M$j; path=\$P$j"
  if [ -d "/mnt/$j" ]; then mkdir -p "$path"; else mkdir -p "$(dirname "$path")"; : > "$path"; fi
  mount --bind "/mnt/$j" "$path"
  [ "$mode" = "--ro" ] && mount -o remount,ro,bind "$path"   # directories and single files alike (a file mapped --ro cannot be altered)
  j=$((j+1))
done
umount -l /mnt
[ -n "$CWD" ] && cd "$CWD"
exec "$@"
