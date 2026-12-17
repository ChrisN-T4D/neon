"""Assistant router for the phone sheet (PLAN.md "Router"). A question is classified by the small `voice` model, then
answered by the model that route calls for, streamed back as text chunks. Only chat/hard are wired to models; routes whose
handlers do not exist yet (home, phone, search) are answered by the big model and labelled `<route>*` so the UI never
pretends an action happened."""
from __future__ import annotations

import json
import os

from typing import AsyncIterator, Protocol

import httpx

OWNER = os.environ.get("NEON_OWNER_NAME", "the owner")  # whose phone this is (Neon's setup sets it)

BROKER = os.environ.get("ASSIST_LLM_URL", "http://127.0.0.1:11402/v1/chat/completions")
# The local models: a small fast one for routing and chat, a big one for answers. Your lab broker names them voice and deep; set
# ASSIST_SMALL_MODEL / ASSIST_BIG_MODEL to the names your server uses (Neon's setup passes the local model it was given).
SMALL, BIG = os.environ.get("ASSIST_SMALL_MODEL", "voice"), os.environ.get("ASSIST_BIG_MODEL", "deep")
ROUTES = ("chat", "hard", "home", "phone", "search")
SYSTEM = (f"You are {OWNER}'s phone assistant. Answer briefly and plainly; the answer may be read aloud. "
          "You cannot control devices or the phone from this reply; if asked to, say what you would do and that it is not wired yet.")
CLASSIFY = ('Classify the user message into exactly one route and answer with only JSON like {"route":"chat"}. '
            'Routes: chat = small talk or quick fact; hard = reasoning, writing, code, long explanation; '
            'home = lights, thermostat, reminders, house devices; phone = act on this phone (ring, flashlight, timer, alarm, open app, notify); '
            'search = needs fresh web information.')


class LLM(Protocol):
    async def complete(self, model: str, system: str, user: str, max_tokens: int) -> str: ...
    def stream(self, model: str, system: str, user: str, max_tokens: int) -> AsyncIterator[str]: ...


class BrokerLLM:
    def __init__(self, url: str = BROKER):
        self.url = url

    def _body(self, model, system, user, max_tokens, stream):
        return {"model": model, "stream": stream, "max_tokens": max_tokens, "temperature": 0.3,
                "chat_template_kwargs": {"enable_thinking": False},
                "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}

    async def complete(self, model, system, user, max_tokens):
        async with httpx.AsyncClient(timeout=60) as c:
            r = await c.post(self.url, json=self._body(model, system, user, max_tokens, False), headers={"X-Deep-Job": "phone-assist"})
            r.raise_for_status()
            return r.json()["choices"][0]["message"].get("content") or ""

    async def stream(self, model, system, user, max_tokens):
        async with httpx.AsyncClient(timeout=httpx.Timeout(120, read=60)) as c:
            async with c.stream("POST", self.url, json=self._body(model, system, user, max_tokens, True), headers={"X-Deep-Job": "phone-assist"}) as r:
                r.raise_for_status()
                async for line in r.aiter_lines():
                    if not line.startswith("data:"):
                        continue
                    data = line[5:].strip()
                    if data == "[DONE]":
                        return
                    try:
                        delta = json.loads(data)["choices"][0]["delta"].get("content")
                    except (ValueError, KeyError, IndexError):
                        continue
                    if delta:
                        yield delta


async def classify(llm: LLM, text: str) -> str:
    try:
        out = await llm.complete(SMALL, CLASSIFY, text, 24)
        i, j = out.find("{"), out.rfind("}")
        route = json.loads(out[i:j + 1]).get("route")
        return route if route in ROUTES else "hard"
    except Exception:  # noqa: BLE001 - a failed classifier must not stop the answer; the big model is the safe default
        return "hard"


async def answer(llm: LLM, text: str) -> AsyncIterator[tuple[str, str]]:
    """Yield (route_label, chunk). The label is the same on every item; the first item may have an empty chunk."""
    route = await classify(llm, text)
    label = route if route in ("chat", "hard") else route + "*"
    model = SMALL if route == "chat" else BIG
    yield label, ""
    async for piece in llm.stream(model, SYSTEM, text, 700):
        yield label, piece


class NeonUnavailable(Exception):
    """The shell could not be reached or refused before any text came back; the caller falls back to the local router."""


class NeonRefused(Exception):
    """The shell understood a decision and said no (unknown card, already answered, a notification may not approve this card, ...)."""

    def __init__(self, status: int, message: str):
        super().__init__(f"shell answered {status}: {message}")
        self.status, self.message = status, message


class NeonClient:
    """The phone's questions go to the same Neon as the desktop chat (the shell's /phone/ask), which has the tools (reminders,
    to-dos, devices, the phone itself) and the same conversation. The reply streams back as lines of JSON."""

    def __init__(self, url: str | None = None, token_file: str | None = None):
        self.url = (url or os.environ.get("NEON_SHELL_URL", "http://127.0.0.1:8791")).rstrip("/")
        self.token_file = token_file or os.environ.get("NEON_ASK_TOKEN_FILE", os.path.expanduser("~/.config/assistant-shell/phone-ask-token"))

    def _token(self) -> str:
        try:
            return open(self.token_file).read().strip()
        except OSError as e:
            raise NeonUnavailable("no token") from e

    async def decide(self, ask_id: str, choice: str, via: str, transport: httpx.AsyncBaseTransport | None = None) -> dict:
        """Forward the owner's tap on an approval card to the shell (POST /phone/answer, same phone token as /phone/ask). Returns the shell's JSON
        ({ok, outcome, text, ...}); NeonRefused if the shell said no, NeonUnavailable if it could not be reached. The shell, not this
        gateway, decides whether the answer is allowed."""
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(60, connect=3), transport=transport) as c:
                r = await c.post(f"{self.url}/phone/answer", json={"askId": ask_id, "choice": choice, "via": via}, headers={"Authorization": f"Bearer {self._token()}"})
        except httpx.TransportError as e:
            raise NeonUnavailable(type(e).__name__) from e
        try:
            body = r.json()
        except ValueError:
            body = {}
        if not isinstance(body, dict):
            body = {}
        if r.status_code != 200:
            raise NeonRefused(r.status_code, str(body.get("error", ""))[:120])
        return body

    async def answer(self, text: str, transport: httpx.AsyncBaseTransport | None = None) -> AsyncIterator[tuple[str, str]]:
        spoke = False
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(200, connect=3), transport=transport) as c:
                async with c.stream("POST", f"{self.url}/phone/ask", json={"text": text}, headers={"Authorization": f"Bearer {self._token()}"}) as r:
                    if r.status_code != 200:
                        raise NeonUnavailable(f"shell answered {r.status_code}")
                    yield "neon", ""
                    async for line in r.aiter_lines():
                        if not line.strip():
                            continue
                        ev = json.loads(line)
                        if ev.get("type") == "text" and ev.get("text"):
                            yield "neon", (" " if spoke else "") + ev["text"]
                            spoke = True
                        elif ev.get("type") == "aside" and ev.get("text"):
                            yield "aside", ev["text"]
                        elif ev.get("type") == "error":
                            raise RuntimeError(ev.get("message", "failed"))
                        elif ev.get("type") == "done":
                            return
        except (httpx.TransportError, json.JSONDecodeError) as e:
            if spoke:
                raise RuntimeError("connection to Neon dropped") from e
            raise NeonUnavailable(type(e).__name__) from e
