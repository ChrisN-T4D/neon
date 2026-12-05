# Source this from a GPU workload coordinator so Neon's decision model (about 5 GB of a 12 GB card) steps aside while a heavy
# generator needs the card, and comes back after. While it is stopped Neon only gives no suggestions; nothing else changes.
#   . /path/to/coordinator-hook.sh
#   decision_pause      when a heavy job is admitted (next to stopping or pausing anything else)
#   decision_resume     when it is released
#   decision_ensure     on reconcile with no heavy job active (after a reboot, a manual stop)
# On the GPU machine these calls live inline in ~/.local/bin/gpu-workload-coordinator (pause_decision / resume_decision; added 2026-11-29,
# the original is gpu-workload-coordinator.bak-20261129-before-decision-model). Keep the two in step.
DECISION_SERVICE="${DECISION_SERVICE:-decision-model.service}"
DECISION_PAUSED_FILE="${DECISION_PAUSED_FILE:-${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/gpu-workloads/decision-paused}"

decision_pause() {
  if systemctl --user is-active --quiet "$DECISION_SERVICE"; then
    echo "[decision-hook] pausing the Neon decision model ($DECISION_SERVICE)"
    mkdir -p "$(dirname "$DECISION_PAUSED_FILE")"; touch "$DECISION_PAUSED_FILE"
    systemctl --user stop "$DECISION_SERVICE"
  fi
}

decision_resume() {
  if [ -e "$DECISION_PAUSED_FILE" ]; then
    echo "[decision-hook] resuming the Neon decision model ($DECISION_SERVICE)"
    systemctl --user start "$DECISION_SERVICE"
    rm -f "$DECISION_PAUSED_FILE"
  fi
}

decision_ensure() {
  if systemctl --user is-enabled --quiet "$DECISION_SERVICE" 2>/dev/null && ! systemctl --user is-active --quiet "$DECISION_SERVICE"; then
    echo "[decision-hook] starting the Neon decision model because no heavy job is active"
    systemctl --user start "$DECISION_SERVICE"
  fi
  rm -f "$DECISION_PAUSED_FILE"
}
