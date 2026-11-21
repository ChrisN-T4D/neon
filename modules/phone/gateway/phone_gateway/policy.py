"""Policy engine: who may call what, at which tier (PROTOCOL.md sections 4, 6, 7). Pure logic, no I/O except the lock file.

Every check fails closed. The app re-checks tiers independently; the stricter side wins.
"""
from __future__ import annotations

import hashlib
import hmac
import time
from collections import defaultdict, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import jsonschema
import yaml

from .protocol import ErrorCode

TIER_ORDER = {"auto": 0, "confirm": 1}

EXPLICIT_ONLY = frozenset({"phone_approval", "phone_approval_cancel"})  # never covered by a "*" allowlist; see Policy.agent_may

DEFAULT_RATE = (30, 60)  # calls, seconds
DEFAULT_LIMITS: dict[str, tuple[int, int]] = {
    "phone.send_sms": (5, 3600),
    "phone.ring": (3, 600),
}
# Hard-coded floor; policy.yaml can only add to it. Substring match on the package name.
BASE_DENY_PACKAGES = (
    "com.android.settings", "com.samsung.android.spay", "com.google.android.apps.walletnfcrel",
    "com.samsung.android.samsungpass", "com.x8bit.bitwarden", "com.lastpass", "com.agilebits.onepassword",
    "com.google.android.apps.authenticator2", "com.authy",
)


def load_tools(path: str | Path) -> dict[str, dict[str, Any]]:
    tools = yaml.safe_load(Path(path).read_text())["tools"]
    for name, spec in tools.items():
        jsonschema.Draft202012Validator.check_schema(spec["args_schema"])
        if spec["tier"] not in TIER_ORDER:
            raise ValueError(f"{name}: tier must be auto or confirm, not {spec['tier']!r}")
        spec.setdefault("milestone", "M1")
    return tools


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


@dataclass(frozen=True)
class Decision:
    allowed: bool
    tier: str | None = None            # 'auto' | 'confirm' when allowed
    extra_confirm: str | None = None   # e.g. 'biometric'
    code: ErrorCode | None = None      # set when not allowed
    reason: str = ""
    args: dict[str, Any] = field(default_factory=dict)  # args with schema defaults applied


def _deny(code: ErrorCode, reason: str) -> Decision:
    return Decision(False, code=code, reason=reason)


class Policy:
    def __init__(
        self,
        tools: dict[str, dict[str, Any]],
        agents: dict[str, dict[str, Any]],
        lock_path: str | Path,
        enabled_milestones: tuple[str, ...] = ("M1",),
        rate_limits: dict[str, tuple[int, int]] | None = None,
        deny_packages: tuple[str, ...] = (),
        clock=time.monotonic,
    ):
        self.tools = tools
        self._token_to_agent = {a["token_sha256"]: name for name, a in agents.items()}
        self._agent_tools = {name: set(a.get("tools", [])) for name, a in agents.items()}
        self.lock_path = Path(lock_path)
        self.enabled_milestones = enabled_milestones
        self.limits = {**DEFAULT_LIMITS, **(rate_limits or {})}
        self.deny_packages = BASE_DENY_PACKAGES + tuple(deny_packages)
        self._clock = clock
        self._calls: dict[tuple[str, str], deque[float]] = defaultdict(deque)

    # ---- agents ---------------------------------------------------------
    def authenticate(self, bearer_token: str | None) -> str | None:
        """Return the agent name for a bearer token, else None. Constant-time comparison per candidate."""
        if not bearer_token:
            return None
        h = hash_token(bearer_token)
        found = None
        for known, name in self._token_to_agent.items():
            if hmac.compare_digest(known, h):
                found = name
        return found

    def agent_may(self, agent: str, name: str) -> bool:
        """True if the agent's allowlist covers `name` (wire name phone.x or MCP name phone_x).

        The approval-card tools are the exception: a "*" allowlist does not cover them. They put a notification with Approve buttons on
        the owner's phone, so only an agent that is named for them (the shell) may raise one; any other agent could dress up a fake request.
        """
        allowed = self._agent_tools.get(agent, set())
        mcp_name = name.replace(".", "_")
        if mcp_name in EXPLICIT_ONLY:
            return mcp_name in {a.replace(".", "_") for a in allowed}
        return "*" in allowed or name in allowed or mcp_name in allowed

    def visible_tools(self, agent: str) -> list[str]:
        """Wire names of tools this agent may see: allowlisted and in an enabled milestone."""
        return [n for n, s in self.tools.items() if s["milestone"] in self.enabled_milestones and self.agent_may(agent, n)]

    # ---- lock -----------------------------------------------------------
    def locked(self) -> bool:
        return self.lock_path.exists()

    def lock(self) -> None:
        self.lock_path.touch()

    def unlock(self) -> None:
        self.lock_path.unlink(missing_ok=True)

    # ---- decision -------------------------------------------------------
    def decide(self, agent: str, tool: str, args: dict[str, Any] | None) -> Decision:
        args = dict(args or {})
        if self.locked():
            return _deny(ErrorCode.LOCKED, "phone access is locked")
        spec = self.tools.get(tool)
        if spec is None:
            return _deny(ErrorCode.UNKNOWN_TOOL, f"unknown tool {tool}")
        if spec["milestone"] not in self.enabled_milestones:
            return _deny(ErrorCode.UNSUPPORTED, f"{tool} is not enabled yet")
        if not self.agent_may(agent, tool):
            return _deny(ErrorCode.DENIED, f"agent {agent} may not call {tool}")

        schema = spec["args_schema"]
        for key, prop in schema.get("properties", {}).items():
            if key not in args and "default" in prop:
                args[key] = prop["default"]
        try:
            jsonschema.Draft202012Validator(schema).validate(args)
        except jsonschema.ValidationError as e:
            return _deny(ErrorCode.BAD_ARGS, e.message[:200])

        if tool == "phone.launch_app":
            target = str(args.get("package", "")).lower()
            if target and any(bad in target for bad in self.deny_packages):
                return _deny(ErrorCode.DENIED, "that app is on the deny list")

        tier = spec["tier"]
        for cond, override in (spec.get("tier_overrides") or {}).items():
            key, _, value = cond.partition("=")
            if str(args.get(key)) == value and TIER_ORDER[override] > TIER_ORDER[tier]:
                tier = override

        limited = self._rate_limited(agent, tool)
        if limited:
            return _deny(ErrorCode.DENIED, limited)
        return Decision(True, tier=tier, extra_confirm=spec.get("extra_confirm"), args=args)

    def _rate_limited(self, agent: str, tool: str) -> str | None:
        count, per = self.limits.get(tool, DEFAULT_RATE)
        now = self._clock()
        q = self._calls[(agent, tool)]
        while q and now - q[0] >= per:
            q.popleft()
        if len(q) >= count:
            return f"rate_limited: {count} calls per {per}s for {tool}"
        q.append(now)
        return None
