#!/bin/sh
# Try another decision model on the same port, by hand, to compare it with Kev-4B (Settings > Intake's check, or the owner's labels).
# The service is stopped while you try; start it again when done:  systemctl --user start decision-model.service
#   try-model.sh --host <LAN address> -hf ggml-org/Kev-9B-GGUF:Q4_K_M     (downloads go to <dir>/models)
#   try-model.sh --host <LAN address> -m /path/to/model.gguf
#   try-model.sh --stop
# Options before the model: --port 8160, --dir ~/decision-model. Logs: <dir>/try.log
set -eu
HOST='' PORT=8160 DIR="$HOME/decision-model"
while [ $# -gt 0 ]; do case "$1" in --host) HOST=$2; shift 2 ;; --port) PORT=$2; shift 2 ;; --dir) DIR=$2; shift 2 ;; *) break ;; esac; done
PID="$DIR/try.pid"
if [ "${1:-}" = --stop ]; then [ -f "$PID" ] && kill "$(cat "$PID")" 2>/dev/null; rm -f "$PID"; echo "stopped"; exit 0; fi
[ -n "$HOST" ] || { echo "say --host <this machine's LAN address>" >&2; exit 1; }
SERVER=$(ls "$DIR"/llama-*/llama-*/llama-server 2>/dev/null | tail -1); [ -x "$SERVER" ] || { echo "no llama-server under $DIR: run install.sh first" >&2; exit 1; }
if systemctl --user is-active --quiet decision-model.service; then echo "stopping decision-model.service while you try"; systemctl --user stop decision-model.service; fi
[ -f "$PID" ] && kill "$(cat "$PID")" 2>/dev/null; sleep 1
LLAMA_CACHE="$DIR/models" nohup "$SERVER" "$@" --host "$HOST" --port "$PORT" -ngl 99 -c 4096 -np 2 > "$DIR/try.log" 2>&1 &
echo $! > "$PID"; echo "started pid $(cat "$PID") on http://$HOST:$PORT (try-model.sh --stop, then systemctl --user start decision-model.service)"
