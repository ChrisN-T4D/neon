"""MCP surface (PROTOCOL.md section 6): one MCP tool per tools.yaml entry plus phone_status.

Agent identity comes from the bearer-auth middleware in app.py via request.state.agent. Tool names use underscores
(phone_ring) because some MCP clients reject dots; the wire name is phone.ring.
"""
from __future__ import annotations

import copy
import json
from typing import Any

import mcp_types as types
from mcp.server.lowlevel import Server

from .version import gateway_version
from .gateway import Gateway


def _agent(ctx) -> str | None:
    req = getattr(ctx, "request", None)
    return getattr(getattr(req, "state", None), "agent", None)


def _text(payload: dict, is_error: bool) -> types.CallToolResult:
    return types.CallToolResult(content=[types.TextContent(type="text", text=json.dumps(payload))], is_error=is_error)


def build_mcp_server(gw: Gateway) -> Server:
    def schema_for(spec: dict) -> dict[str, Any]:
        s = copy.deepcopy(spec["args_schema"])
        s.setdefault("properties", {})["device"] = {"type": "string", "description": "Device name; optional when one phone is connected"}
        return s

    async def list_tools(ctx, params) -> types.ListToolsResult:
        agent = _agent(ctx)
        if agent is None:
            return types.ListToolsResult(tools=[])
        tools = [
            types.Tool(name=n.replace(".", "_"), description=f"{gw.policy.tools[n]['description']} Tier: {gw.policy.tools[n]['tier']}.",
                       input_schema=schema_for(gw.policy.tools[n]))
            for n in gw.policy.visible_tools(agent)
        ]
        if gw.policy.agent_may(agent, "phone_status"):
            tools.append(types.Tool(name="phone_status", description="Connected phones, battery and last-seen.",
                                    input_schema={"type": "object", "properties": {}, "additionalProperties": False}))
        return types.ListToolsResult(tools=tools)

    async def call_tool(ctx, params) -> types.CallToolResult:
        agent = _agent(ctx)
        if agent is None:
            return _text({"ok": False, "error": {"code": "denied", "message": "unauthenticated"}}, True)
        name = params.name
        args = dict(params.arguments or {})
        if name == "phone_status":
            if not gw.policy.agent_may(agent, "phone_status"):
                return _text({"ok": False, "error": {"code": "denied", "message": "not allowed"}}, True)
            return _text({"ok": True, "data": gw.status(), "gateway_version": gateway_version()}, False)
        wire = name.replace("_", ".", 1)
        device = args.pop("device", None)
        res = await gw.call_tool(agent, wire, args, device=device)
        return _text(res, not res["ok"])

    return Server("phone-gateway", version="0.1.0", on_list_tools=list_tools, on_call_tool=call_tool)
