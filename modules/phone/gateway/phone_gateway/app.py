"""ASGI app: /device (WebSocket), /pair (POST), /mcp (streamable HTTP, bearer auth). One port, bound only to the
tailnet and loopback addresses by cli.py (PROTOCOL.md section 1)."""
from __future__ import annotations

import json
import re
import os
import hmac
import logging
import time

from mcp.server.transport_security import TransportSecuritySettings
from starlette.requests import Request
from starlette.responses import JSONResponse
from starlette.routing import Route, WebSocketRoute
from starlette.websockets import WebSocket

from .auth import AuthError
from .gateway import Gateway
from .mcp_server import build_mcp_server

MAX_PAIR_BODY = 8192
log = logging.getLogger("phone_gateway")


class BearerMiddleware:
    """Pure ASGI middleware: /mcp requires `Authorization: Bearer <agent token>`; sets scope['state']['agent']."""

    def __init__(self, app, gw: Gateway):
        self.app, self.gw = app, gw

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http" and scope["path"].startswith("/mcp"):
            auth = dict(scope["headers"]).get(b"authorization", b"").decode("latin-1")
            token = auth[7:] if auth.lower().startswith("bearer ") else None
            agent = self.gw.policy.authenticate(token)
            if agent is None:
                await JSONResponse({"error": "unauthorized"}, status_code=401, headers={"WWW-Authenticate": "Bearer"})(scope, receive, send)
                return
            scope.setdefault("state", {})["agent"] = agent
        await self.app(scope, receive, send)


def _fallbacks() -> list[str]:
    """The backup routes to this gateway (PHONE_GATEWAY_FALLBACK_URLS, comma separated), tried after its main address."""
    return [u.strip() for u in os.environ.get("PHONE_GATEWAY_FALLBACK_URLS", "").split(",") if u.strip()]


def create_app(gw: Gateway, allowed_hosts: list[str]):
    # Neon makes phone pairing codes from Settings > Devices through this route. It needs the admin token (a file setup made, compared
    # in constant time); without that file the route does not exist. The payload carries the public addresses the app should use.
    admin_file = os.environ.get("PHONE_GATEWAY_ADMIN_TOKEN_FILE")

    async def admin_pair(request: Request) -> JSONResponse:
        if not admin_file or not os.path.exists(admin_file):
            return JSONResponse({"error": "not found"}, status_code=404)
        want = open(admin_file).read().strip().encode()
        auth = request.headers.get("authorization", "")
        got = (auth[7:] if auth.lower().startswith("bearer ") else "").encode()
        if not want or not hmac.compare_digest(want, got):
            return JSONResponse({"error": "unauthorized"}, status_code=401)
        try:
            name = str(json.loads(await request.body())["name"])
        except Exception:  # noqa: BLE001
            return JSONResponse({"error": "bad request"}, status_code=400)
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,30}", name):
            return JSONResponse({"error": "phone name: lowercase letters, digits and hyphens"}, status_code=400)
        code = gw.store.create_pairing(name)
        # the backup routes too, so a phone that pairs from Neon's page can try each one (Tailscale off at home: the LAN address still works)
        return JSONResponse({"url": os.environ.get("PHONE_GATEWAY_PUBLIC_URL", ""), "fallback_urls": _fallbacks(), "neon_url": os.environ.get("NEON_PUBLIC_URL", ""),
                             "code": code, "name": name, "expires_in_s": 300})

    async def pair(request: Request) -> JSONResponse:
        source = request.client.host if request.client else "unknown"
        body = await request.body()
        if len(body) > MAX_PAIR_BODY:
            return JSONResponse({"error": "too large"}, status_code=413)
        try:
            data = json.loads(body)
            code, name, pem = str(data["code"]), str(data["device_name"]), str(data["public_key_pem"])
        except Exception:  # noqa: BLE001
            return JSONResponse({"error": "bad request"}, status_code=400)
        try:
            dev = gw.pair(source, code, name, pem)
        except AuthError as e:
            log.warning("pairing refused from %s: %s", source, e)
            status = 429 if "too many" in str(e) else 403
            return JSONResponse({"error": "pairing refused"}, status_code=status)  # no detail for a probe
        # Where Neon is and the backup routes to this gateway, so the app carries no install's addresses (it stores both at pairing).
        return JSONResponse({"device_id": dev.device_id, "neon_url": os.environ.get("NEON_PUBLIC_URL", ""), "fallback_urls": _fallbacks()})

    async def device(ws: WebSocket) -> None:
        src = ws.client.host if ws.client else "unknown"
        fwd = ws.headers.get("x-forwarded-for")   # set by Traefik on the public route; only a log note, never trusted
        log.info("device socket opened from %s%s", src, f" (proxied, forwarded for {fwd})" if fwd else "")
        t0 = time.monotonic()
        try:
            await gw.handle_device(ws)
        finally:
            log.info("device socket from %s closed after %ds", src, int(time.monotonic() - t0))

    mcp_app = build_mcp_server(gw).streamable_http_app(
        streamable_http_path="/mcp",
        transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=True, allowed_hosts=allowed_hosts, allowed_origins=[]),
        custom_starlette_routes=[Route("/pair", pair, methods=["POST"]), Route("/admin/pair", admin_pair, methods=["POST"])],
    )
    mcp_app.router.routes.append(WebSocketRoute("/device", device))
    mcp_app.add_middleware(BearerMiddleware, gw=gw)
    return mcp_app
