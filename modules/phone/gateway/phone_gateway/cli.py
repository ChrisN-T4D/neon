"""phone-gateway command line: serve, pair, devices, revoke, lock/unlock, agent-add/list/remove, tail."""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import secrets
import logging
import socket
import sys
import time
from pathlib import Path

import uvicorn
import yaml

from .app import create_app
from .audit import AuditLog
from .auth import DeviceStore
from .gateway import Gateway
from .policy import Policy, hash_token, load_tools

STATE = Path(os.environ.get("PHONE_GATEWAY_STATE", Path.home() / ".local/state/phone-gateway"))
CONFIG = Path(os.environ.get("PHONE_GATEWAY_CONFIG", Path.home() / ".config/phone-gateway"))
TOOLS_YAML = Path(__file__).resolve().parent.parent / "tools.yaml"
# Defaults are safe for a bare install (loopback only). In Neon's Docker stack the entrypoint binds 0.0.0.0 inside the container,
# where only Traefik and Neon can reach it.
DEFAULT_SETTINGS = {"bind_ip": "127.0.0.1", "port": 11410, "extra_bind_ips": [], "enabled_milestones": ["M1"], "rate_limits": {}, "deny_packages": []}


def _ensure_dirs() -> None:
    STATE.mkdir(parents=True, exist_ok=True, mode=0o700)
    CONFIG.mkdir(parents=True, exist_ok=True, mode=0o700)


def load_settings() -> dict:
    p = CONFIG / "policy.yaml"
    return {**DEFAULT_SETTINGS, **(yaml.safe_load(p.read_text()) or {} if p.exists() else {})}


def load_agents() -> dict:
    p = CONFIG / "agents.yaml"
    return (yaml.safe_load(p.read_text()) or {}).get("agents", {}) if p.exists() else {}


def save_agents(agents: dict) -> None:
    p = CONFIG / "agents.yaml"
    p.write_text(yaml.safe_dump({"agents": agents}))
    p.chmod(0o600)


def _ensure_neon_agent() -> None:
    """In Neon's stack, Neon is an agent with every tool; its token is a file setup made. Only the hash is kept here."""
    f = os.environ.get("PHONE_GATEWAY_NEON_TOKEN_FILE")
    if not f or not Path(f).exists():
        return
    token = Path(f).read_text().strip()
    agents = load_agents()
    want = ["*", "phone_approval", "phone_approval_cancel"]
    if agents.get("neon", {}).get("token_sha256") != hash_token(token) or agents["neon"].get("tools") != want:
        # every tool, plus the approval-card tools, which a "*" never covers: Neon is the one agent that raises approval cards on the phone
        agents["neon"] = {"token_sha256": hash_token(token), "tools": ["*", "phone_approval", "phone_approval_cancel"]}
        save_agents(agents)


def build() -> tuple[Gateway, dict]:
    _ensure_dirs()
    _ensure_neon_agent()
    s = load_settings()
    limits = {k: tuple(v) for k, v in (s.get("rate_limits") or {}).items()}
    policy = Policy(load_tools(TOOLS_YAML), load_agents(), STATE / "lock", tuple(s["enabled_milestones"]),
                    limits, tuple(s["deny_packages"]))
    return Gateway(DeviceStore(STATE / "devices.db"), policy, AuditLog(STATE / "audit.db")), s


log = logging.getLogger("phone_gateway")
BIND_WAIT_S = 180   # at boot the tailnet address can appear after this service starts; keep trying instead of crash-looping


def _setup_logging() -> None:
    """The gateway's own INFO lines (connect, disconnect, auth failure) were dropped: only uvicorn's loggers were configured."""
    if log.handlers:
        return
    h = logging.StreamHandler()   # stderr -> the journal adds the timestamp
    h.setFormatter(logging.Formatter("%(levelname)s phone_gateway: %(message)s"))
    log.addHandler(h)
    log.setLevel(logging.INFO)
    log.propagate = False


async def _bind(host: str, port: int, required: bool):
    """Bind one listening socket. Wait up to BIND_WAIT_S for the address to exist; then fail (required) or skip (optional)."""
    deadline = time.monotonic() + BIND_WAIT_S
    warned = False
    while True:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind((host, port))
            log.info("listening on %s:%d", host, port)
            return sock
        except OSError as e:
            sock.close()
            if time.monotonic() >= deadline:
                if required:
                    raise
                log.warning("not listening on %s:%d (%s); continuing without it", host, port, e)
                return None
            if not warned:
                log.warning("cannot bind %s:%d yet (%s); retrying for up to %ds", host, port, e, BIND_WAIT_S)
                warned = True
            await asyncio.sleep(2)


async def serve() -> None:
    gw, s = build()
    port = int(s["port"])
    _setup_logging()
    primary = [s["bind_ip"]] if s["bind_ip"] == "0.0.0.0" else list(dict.fromkeys([s["bind_ip"], "127.0.0.1"]))  # 0.0.0.0 already covers loopback
    extra = [h for h in (s.get("extra_bind_ips") or []) if h not in primary]   # LAN address: backup route for Traefik and home wifi
    hosts = primary + extra
    # Host names the MCP endpoint answers to (DNS-rebinding protection): every bound address, plus PHONE_GATEWAY_ALLOWED_HOSTS (Neon's
    # internal name, the public phone host behind Traefik).
    named = [h.strip() for h in os.environ.get("PHONE_GATEWAY_ALLOWED_HOSTS", "").split(",") if h.strip()]
    app = create_app(gw, [f"{h}:{port}" for h in hosts] + [f"localhost:{port}"] + named + [f"{h}:{port}" for h in named if ":" not in h])
    # One server on one pre-bound socket per allowed address: the MCP session manager can only start once per app,
    # and binding explicitly guarantees nothing listens on any other interface.
    socks = []
    for h in hosts:
        sock = await _bind(h, port, required=h in primary)
        if sock is not None:
            socks.append(sock)
    await uvicorn.Server(uvicorn.Config(app, log_level="info", ws_max_size=262144, ws_ping_interval=20, ws_ping_timeout=20, lifespan="on")).serve(sockets=socks)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="phone-gateway")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("serve")
    p = sub.add_parser("pair"); p.add_argument("--name", required=True)
    sub.add_parser("devices")
    p = sub.add_parser("revoke"); p.add_argument("device")
    sub.add_parser("lock"); sub.add_parser("unlock")
    p = sub.add_parser("agent-add"); p.add_argument("name"); p.add_argument("--tools", required=True, help="comma list (phone_notify,...) or *")
    sub.add_parser("agent-list")
    p = sub.add_parser("agent-remove"); p.add_argument("name")
    p = sub.add_parser("tail"); p.add_argument("-n", type=int, default=20)
    a = ap.parse_args(argv)

    if a.cmd == "serve":
        asyncio.run(serve()); return 0
    _ensure_dirs()
    s = load_settings()
    store = DeviceStore(STATE / "devices.db")
    if a.cmd == "pair":
        code = store.create_pairing(a.name)
        print(json.dumps({"url": os.environ.get("PHONE_GATEWAY_PUBLIC_URL") or f"http://{s['bind_ip']}:{s['port']}", "code": code, "expires_in_s": 300}))
    elif a.cmd == "devices":
        for d in store.list():
            print(f"{d.name:20s} {d.device_id}  {'REVOKED' if d.revoked else 'active'}")
    elif a.cmd == "revoke":
        n = store.revoke(a.device); print(f"revoked {n} device(s); a connected phone is dropped within ~25 s")
    elif a.cmd == "lock":
        (STATE / "lock").touch(); print("locked: all tool calls are refused")
    elif a.cmd == "unlock":
        (STATE / "lock").unlink(missing_ok=True); print("unlocked")
    elif a.cmd == "agent-add":
        agents = load_agents()
        if a.name in agents:
            sys.exit(f"agent {a.name} exists; remove it first")
        token = secrets.token_urlsafe(32)
        agents[a.name] = {"token_sha256": hash_token(token), "tools": [t.strip() for t in a.tools.split(",")]}
        save_agents(agents)
        print(f"token for {a.name} (shown once, store it in Bitwarden): {token}")
    elif a.cmd == "agent-list":
        for n, v in load_agents().items():
            print(f"{n:16s} tools={','.join(v.get('tools', []))}")
    elif a.cmd == "agent-remove":
        agents = load_agents()
        if agents.pop(a.name, None) is None:
            sys.exit("no such agent")
        save_agents(agents); print("removed (restart the gateway to apply)")
    elif a.cmd == "tail":
        for r in reversed(AuditLog(STATE / "audit.db").tail(a.n)):
            c = {None: "-", True: "yes", False: "no"}[r["confirmed"]]
            print(f"{r['ts']} {r['agent']:10s} {r['tool']:26s} tier={r['tier'] or '-':8s} confirmed={c:3s} {r['status']:10s} {r['ms']}ms {r['args_redacted']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
