#!/usr/bin/env bash
# Install Neon's intake decision model on a Linux machine on your network: llama.cpp's /v1/systemone serving Kev-4B, as the
# user service decision-model.service. Idempotent: run it again to repair or upgrade; whatever is already there with the right
# checksum is kept. No sudo, except once for `loginctl enable-linger $USER` so the service runs without a login (it says so).
#
#   install.sh --host <this machine's LAN address> [--port 8160] [--backend vulkan|cuda|cpu] [--dir ~/decision-model]
#   install.sh ... --dry-run       say what it would do, change nothing
#   install.sh ... --print-unit    print the service file it would write
#
# Backends: vulkan (default; any GPU with a Vulkan driver, including NVIDIA drivers too old for the CUDA build), cuda (CUDA 12.8,
# needs NVIDIA driver 570 or later), cpu. Everything downloaded is pinned and checked against SHA-256.
set -euo pipefail

LLAMA_BUILD=b12375
declare -A LLAMA_ASSET=([vulkan]=llama-b12375-bin-ubuntu-vulkan-x64.tar.gz [cuda]=llama-b12375-bin-ubuntu-cuda-12.8-x64.tar.gz [cpu]=llama-b12375-bin-ubuntu-x64.tar.gz)
declare -A LLAMA_SHA=([vulkan]=e5144c8499399c115c7f5319421942252e9e84bf7d78b46f968cd5dbc769df72 [cuda]=36ad425cb846ec831ec48b7789b032e43e6df931f95eed7fcbd7fabdbd521225 [cpu]=89fdf5a4066170fa408a5ebe1510b50bd8a5bab750e49ae531bb1d4cdbae65e3)
MODEL_REPO=ggml-org/Kev-4B-GGUF
MODEL_REV=f4624b6bb7072f1bab726a622c1cad3f96030b9e
MODEL_FILE=Kev-4B-Q8_0.gguf
MODEL_SHA=7c2ebed90560522c2801389db482ac1dc4c36d828f201f6074c1d60e433948da
MODEL_ALIAS=Kev-4B

HOST='' PORT=8160 BACKEND=vulkan DIR="$HOME/decision-model" DRY=0 PRINT=0
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ME="${USER:-$(id -un)}"   # USER is not set everywhere (containers, some service contexts)
die() { echo "install.sh: $*" >&2; exit 1; }
say() { echo "== $*"; }
while [ $# -gt 0 ]; do
  case "$1" in
    --host) HOST="${2:-}"; shift 2 ;;
    --port) PORT="${2:-}"; shift 2 ;;
    --backend) BACKEND="${2:-}"; shift 2 ;;
    --dir) DIR="${2:-}"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --print-unit) PRINT=1; shift ;;
    -h|--help) sed -n '2,14p' "$0"; exit 0 ;;
    *) die "unknown option $1 (see --help)" ;;
  esac
done
[ -n "$HOST" ] || die "say which address to listen on: --host <this machine's LAN address>"
# It reads every chat message, student data included: never on all interfaces, never on a public address.
[[ "$HOST" =~ ^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.|127\.) ]] || die "--host must be a private address (LAN, Tailscale or loopback), not $HOST"
[[ "$PORT" =~ ^[0-9]+$ ]] || die "--port must be a number"
[ -n "${LLAMA_ASSET[$BACKEND]:-}" ] || die "--backend is vulkan, cuda or cpu"

BIN="$DIR/llama-$LLAMA_BUILD/llama-$LLAMA_BUILD"   # the release tarball unpacks into llama-<build>/
SERVER="$BIN/llama-server" MODEL="$DIR/$MODEL_FILE"
UNIT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/decision-model.service"
GPU=$([ "$BACKEND" = cpu ] && echo "" || echo "-ngl 99")
unit() { sed -e "s#@SERVER@#$SERVER#" -e "s#@MODEL@#$MODEL#" -e "s#@ALIAS@#$MODEL_ALIAS#g" -e "s#@HOST@#$HOST#" -e "s#@PORT@#$PORT#g" \
  -e "s#@GPU@ #${GPU:+$GPU }#" -e "s#@BUILD@#$LLAMA_BUILD#" -e "s#@BACKEND@#$BACKEND#" "$HERE/decision-model.service.in"; }
if [ "$PRINT" = 1 ]; then unit; exit 0; fi
run() { if [ "$DRY" = 1 ]; then echo "   would: $*"; else "$@"; fi; }
sha_ok() { [ -f "$1" ] && [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$2" ]; }

say "llama.cpp $LLAMA_BUILD ($BACKEND) in $BIN"
if [ -x "$SERVER" ]; then echo "   already there"
else
  run mkdir -p "$DIR/llama-$LLAMA_BUILD"
  tgz="$DIR/llama-$LLAMA_BUILD/${LLAMA_ASSET[$BACKEND]}"
  run curl -fSL --retry 3 -o "$tgz" "https://github.com/ggml-org/llama.cpp/releases/download/$LLAMA_BUILD/${LLAMA_ASSET[$BACKEND]}"
  if [ "$DRY" = 0 ]; then sha_ok "$tgz" "${LLAMA_SHA[$BACKEND]}" || { rm -f "$tgz"; die "the llama.cpp download does not match its pinned SHA-256"; }; fi
  run tar -xzf "$tgz" -C "$DIR/llama-$LLAMA_BUILD"
  run rm -f "$tgz"
fi

say "model $MODEL_ALIAS ($MODEL_REPO@${MODEL_REV:0:8}/$MODEL_FILE) at $MODEL"
if sha_ok "$MODEL" "$MODEL_SHA"; then echo "   already there, checksum matches"
else
  run curl -fSL --retry 3 -C - -o "$MODEL.part" "https://huggingface.co/$MODEL_REPO/resolve/$MODEL_REV/$MODEL_FILE"
  if [ "$DRY" = 0 ]; then sha_ok "$MODEL.part" "$MODEL_SHA" || { rm -f "$MODEL.part"; die "the model download does not match its pinned SHA-256"; }; mv "$MODEL.part" "$MODEL"; fi
fi

if [ "$BACKEND" != cpu ] && [ "$DRY" = 0 ]; then
  say "GPU"
  devs=$("$SERVER" --list-devices 2>&1 | grep -E '^\s+(Vulkan|CUDA)[0-9]' || true)
  [ -n "$devs" ] && echo "$devs" | sed 's/^ */   /' || echo "   WARNING: llama.cpp sees no GPU; it will run on the CPU (slower, about 1-2 s a decision). Check the driver, or use --backend cpu."
fi

say "service $UNIT"
if [ "$DRY" = 1 ]; then echo "   would write:"; unit | sed 's/^/     /'
else mkdir -p "$(dirname "$UNIT")"; unit > "$UNIT.tmp" && mv "$UNIT.tmp" "$UNIT"; fi
run systemctl --user daemon-reload
run systemctl --user enable decision-model.service
run systemctl --user restart decision-model.service
if [ "$(loginctl show-user "$ME" -p Linger --value 2>/dev/null || echo no)" != yes ]; then
  echo "   NOTE: lingering is off, so the service stops when you log out. Once, with sudo: loginctl enable-linger $ME"
fi
[ "$DRY" = 1 ] && exit 0

say "check"
for _ in $(seq 1 60); do curl -fsS -m 2 "http://$HOST:$PORT/health" >/dev/null 2>&1 && break; sleep 2; done
ans=$(curl -fsS -m 30 "http://$HOST:$PORT/v1/systemone" -H 'content-type: application/json' \
  -d '{"state":"turn off the living room lights","questions":{"q":{"type":"choice","instructions":"Which fits?","criteria":{"chat":"a reply or one-off action","job":"a multi-step build"}}}}' || true)
case "$ans" in *'"choice"'*) echo "   it answers: $ans" | cut -c1-160 ;; *) die "the service did not answer at http://$HOST:$PORT (journalctl --user -u decision-model.service)" ;; esac
cat <<EOF

Done. Now tell Neon where it is: switch on the Decision model add-on (Settings > Add-ons, or ./neon addons), and add to the
host's config/modules.json (side-config/ for a side install; not the copy inside the container, which is replaced at start):
   "decision": { "url": "http://$HOST:$PORT", "model": "$MODEL_ALIAS" }   then ./neon restart.
Settings > Add-ons tests it; Settings > Intake turns on Suggest. Sharing the GPU with heavy jobs: see coordinator-hook.sh.
EOF
