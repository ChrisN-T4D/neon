#!/bin/sh
# Inside Neon's stack the gateway listens on every address of its container: only Traefik (the phone's route) and Neon reach it.
set -eu
mkdir -p "$PHONE_GATEWAY_CONFIG" "$PHONE_GATEWAY_STATE"; chmod 700 "$PHONE_GATEWAY_CONFIG" "$PHONE_GATEWAY_STATE"
[ -f "$PHONE_GATEWAY_CONFIG/policy.yaml" ] || printf 'bind_ip: 0.0.0.0\nport: 11410\nextra_bind_ips: []\nenabled_milestones: ["M1"]\n' > "$PHONE_GATEWAY_CONFIG/policy.yaml"
exec python -m phone_gateway.cli serve
