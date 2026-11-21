#!/bin/sh
# Fills in Neon's address (NEON_ORIGIN) for frame-ancestors, then runs the image's own entrypoint, which substitutes only its own variables.
set -e
case "$NEON_ORIGIN" in https://*|http://*) ;; *) echo "NEON_ORIGIN must be an http(s) origin" >&2; exit 2 ;; esac
T=/etc/nginx/templates/nginx.conf.template # the folder is root-owned, the file is ours: write through /tmp
sed "s|__NEON_ORIGIN__|${NEON_ORIGIN}|g" "$T" > /tmp/nginx.conf.template && cat /tmp/nginx.conf.template > "$T" && rm -f /tmp/nginx.conf.template
exec /usr/local/bin/docker-entrypoint.sh "$@"
