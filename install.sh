#!/usr/bin/env bash
# Neon's installer: checks that this machine can run Neon, then hands over to ./neon setup (the questions) and ./neon up (build and start).
# It installs nothing itself. If Docker is missing it says where Docker's own instructions are, because installing Docker means adding a
# package source to your system, which you should do knowingly.
set -euo pipefail
cd "$(dirname "$0")"
ok() { printf '  \033[32mok\033[0m    %s\n' "$*"; }
warn() { printf '  \033[33mnote\033[0m  %s\n' "$*"; }
fail() { printf '  \033[31mstop\033[0m  %s\n' "$*"; FAILED=1; }
FAILED=0

echo "Checking this machine for Neon..."
[ "$(uname -s)" = Linux ] && ok "Linux ($(uname -m))" || fail "Neon runs on Linux (this is $(uname -s))."
case "$(uname -m)" in x86_64|aarch64) ;; *) warn "untested CPU type $(uname -m); x86_64 and aarch64 are expected" ;; esac

if ! command -v docker >/dev/null 2>&1; then
  fail "Docker is not installed. Install Docker Engine for your distribution: https://docs.docker.com/engine/install/"
elif ! docker info >/dev/null 2>&1; then
  fail "Docker is installed but this user cannot use it. Add yourself to the docker group (sudo usermod -aG docker \"$USER\"), then log out and in again."
else
  ok "Docker $(docker version --format '{{.Server.Version}}' 2>/dev/null)"
  if v="$(docker compose version --short 2>/dev/null)"; then
    major="${v%%.*}"; rest="${v#*.}"; minor="${rest%%.*}"
    if [ "${major:-0}" -gt 2 ] || { [ "${major:-0}" -eq 2 ] && [ "${minor:-0}" -ge 20 ]; }; then ok "Docker Compose $v"; else fail "Docker Compose $v is too old; 2.20 or newer is needed (update the docker-compose-plugin package)."; fi
  else
    fail "the Docker Compose plugin is missing (the docker-compose-plugin package; 'docker compose version' must work)."
  fi
fi

for c in openssl systemctl; do command -v "$c" >/dev/null 2>&1 && ok "$c" || fail "$c is required for setup"; done
if [ -x /usr/bin/node ]; then ok "Node.js at /usr/bin/node"; else fail "Node.js is required at /usr/bin/node for the engine helper"; fi
if command -v systemctl >/dev/null 2>&1; then
  systemctl --user show-environment >/dev/null 2>&1 && ok "user systemd is available" || fail "user systemd is unavailable; sign in with a user session and try again"
fi
for c in git curl; do command -v "$c" >/dev/null 2>&1 && ok "$c" || warn "$c not found (useful for updates and troubleshooting)"; done

free_gb="$(df -Pk . | awk 'NR==2 { printf "%d", $4 / 1048576 }')"
[ "${free_gb:-0}" -ge 20 ] && ok "${free_gb} GB free here" || warn "only ${free_gb} GB free here; the images need about 20 GB"

for p in 80 443; do
  if command -v ss >/dev/null 2>&1 && ss -ltnH 2>/dev/null | awk '{print $4}' | grep -qE "(^|:)$p\$"; then
    warn "port $p is already in use; set HTTP_PORT / HTTPS_PORT (and HTTP_BIND / HTTPS_BIND) in .env after setup, or stop what uses it"
  fi
done

if [ "$FAILED" -ne 0 ]; then echo; echo "Fix the items marked stop, then run ./install.sh again."; exit 1; fi

echo
echo "This machine is ready. Next, ./neon setup asks a few questions (your name, sign-in, host names, which modules)."
if [ -f .env ]; then
  a=n; [ -t 0 ] && { read -r -p "Neon is already set up here. Run setup again to change answers? [y/N] " a || a=n; }
  [[ "${a:-n}" =~ ^[Yy] ]] || { echo "Leaving the setup as it is. Start or update with ./neon up."; exit 0; }
fi
./neon setup
echo
# Only ask when someone is at the terminal: an unanswered question must never start a long build.
a=n; if [ -t 0 ]; then read -r -p "Build and start Neon now (./neon up; the first build takes a while)? [Y/n] " a || a=n; a="${a:-y}"; fi
if [[ "$a" =~ ^[Yy] ]]; then ./neon up; else echo "When you are ready: ./neon up"; fi
