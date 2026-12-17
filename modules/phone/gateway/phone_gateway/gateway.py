"""Gateway core: device connections, tool-call routing, pairing rate limit (PROTOCOL.md sections 2-4, 6-7).

Framework-neutral except for the `ws` object, which only needs: accept(), send_text(), receive_text(), close(code).
(Starlette's WebSocket satisfies this; tests use a fake.)
"""
from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections import defaultdict, deque
from dataclasses import dataclass, field
from typing import Any

import base64
import re

from . import assist
from . import voice as voicemod
from . import screen as screenmod
from .audit import AuditLog
from .auth import AuthError, Device, DeviceStore, new_nonce, verify_hello
from .policy import Policy
from .protocol import Answer, Approval, ApprovalCancel, Ask, Audio, EndOfSpeech, Image, Decision, DecisionResult, Speech, Transcript, Call, Challenge, Bye, ErrorCode, Event, Hello, Ping, Pong, ProtocolError, Ready, Result, dump, parse_device_message

log = logging.getLogger("phone_gateway")

HELLO_TIMEOUT_S = 10
PING_EVERY_S = 25
DEAD_AFTER_S = 70            # no frame at all for this long -> drop the connection
SEND_TIMEOUT_S = 10          # a send to a half-open socket can block once buffers fill; treat that as dead
CLOSE_TIMEOUT_S = 3          # best-effort close; never wait on a dead peer
AUTO_DEADLINE_MS = 15_000
CONFIRM_DEADLINE_MS = 60_000
MAX_BAD_FRAMES = 5
MAX_EVENTS = 50
STALE_AUDIO_S = 90                # an utterance that never got its `last` frame is dropped after this
MAX_IMAGE_BYTES = 1_500_000         # a shared screenshot (the app sends about 150-400 KB)
MAX_IMAGES = 3                     # kept per phone, oldest dropped
IMAGE_TTL_S = 900                  # a shared screen is forgotten after 15 minutes
MAX_UTTERANCE_BYTES = 2_000_000   # about 60 s of 16 kHz speech; a longer one is cut off
NOISE_ONLY = re.compile(r"^[\s.,!?]*(thank you\.?|thanks\.?|you|bye\.?)?[\s.,!?]*$", re.I)  # what whisper invents from silence
MAX_ASKS = 2   # concurrent assistant questions per phone; the 27B is single-slot
MAX_RESULT_BYTES = 200_000   # device data is untrusted; cap what we hand to agents
MAX_DECISIONS = 8            # decisions from one phone being forwarded to the shell at once
FRAME_TOOLS = {"phone.approval", "phone.approval_cancel"}   # tools that are a frame to the phone, not a `call` with a `result`


@dataclass
class DeviceConn:
    ws: Any
    device: Device
    app_version: str
    capabilities: list[str]
    pending: dict[str, asyncio.Future] = field(default_factory=dict)
    events: deque = field(default_factory=lambda: deque(maxlen=MAX_EVENTS))
    asks: set = field(default_factory=set)
    decisions: set = field(default_factory=set)   # tasks forwarding a tap on an approval card to the shell
    audio: dict = field(default_factory=dict)   # turn id -> [rate, bytearray, started, image id, stream]: a spoken question being received
    images: dict = field(default_factory=dict)  # image id -> [mime, bytearray, last_used, complete]: shared screenshots, kept briefly
    connected_at: float = field(default_factory=time.time)
    last_seen: float = field(default_factory=time.time)
    last_battery: dict | None = None
    closed: bool = False
    dead: asyncio.Event = field(default_factory=asyncio.Event)   # set once the link is known broken (stale, send failed, replaced)


class PairLimiter:
    """Brute-force guard for the 8-digit pairing code: per-source and global failure limits."""

    def __init__(self, per_source=(5, 60), global_fail=(20, 600), clock=time.monotonic):
        self.per_source, self.global_fail, self._clock = per_source, global_fail, clock
        self._src: dict[str, deque[float]] = defaultdict(deque)
        self._glob: deque[float] = deque()

    def _prune(self, q: deque, window: float) -> None:
        now = self._clock()
        while q and now - q[0] >= window:
            q.popleft()

    def allowed(self, source: str) -> bool:
        self._prune(self._glob, self.global_fail[1])
        q = self._src[source]
        self._prune(q, self.per_source[1])
        return len(self._glob) < self.global_fail[0] and len(q) < self.per_source[0]

    def record_failure(self, source: str) -> None:
        now = self._clock()
        self._src[source].append(now)
        self._glob.append(now)


class Gateway:
    def __init__(self, store: DeviceStore, policy: Policy, audit: AuditLog, llm: assist.LLM | None = None, neon: assist.NeonClient | None = None, stt=None, tts=None, vision=None):
        self.llm = llm or assist.BrokerLLM()
        self.neon = neon if neon is not None else assist.NeonClient()
        self.stt = stt if stt is not None else voicemod.default_stt()
        self.tts = tts if tts is not None else voicemod.ElevenLabs()
        self.vision = vision if vision is not None else screenmod.LocalVision()
        self.store, self.policy, self.audit = store, policy, audit
        self.conns: dict[str, DeviceConn] = {}
        self.pair_limiter = PairLimiter()

    # ------------------------------------------------------------------ pairing
    def pair(self, source: str, code: str, device_name: str, public_key_pem: str) -> Device:
        if not self.pair_limiter.allowed(source):
            raise AuthError("too many pairing attempts")
        try:
            return self.store.complete_pairing(code, device_name, public_key_pem)
        except AuthError:
            self.pair_limiter.record_failure(source)
            raise

    # ------------------------------------------------------------------ device socket
    async def handle_device(self, ws) -> None:
        await ws.accept()
        nonce = new_nonce()
        await ws.send_text(dump(Challenge(nonce=nonce)))
        try:
            text = await asyncio.wait_for(ws.receive_text(), HELLO_TIMEOUT_S)
            raw = json.loads(text)
        except Exception as e:  # noqa: BLE001 - timeout, disconnect, or junk before auth
            log.info("no valid hello before auth (%s)", type(e).__name__)
            try:
                await ws.close(4400)
            except Exception:  # noqa: BLE001 - the peer is already gone; a public endpoint gets many such probes
                pass
            return
        if not isinstance(raw, dict) or raw.get("type") != "hello":
            await ws.close(4400)
            return
        if raw.get("v") != 1:
            await ws.close(4426)  # unsupported protocol version
            return
        try:
            hello = parse_device_message(text)
            if not isinstance(hello, Hello):
                raise ProtocolError("expected hello")
            device = verify_hello(self.store, nonce, hello.device_id, hello.sig)
        except (AuthError, ProtocolError) as e:
            log.info("device auth failed: %s", e)
            await ws.close(4401)
            return

        conn = DeviceConn(ws, device, hello.app_version, hello.capabilities)
        old = self.conns.get(device.device_id)
        self.conns[device.device_id] = conn
        if old is not None:
            await self._drop(old, "replaced by newer connection")
        log.info("device connected: %s (%s)", device.name, hello.app_version)
        await ws.send_text(dump(Ready(t=int(time.time()))))

        pinger = asyncio.create_task(self._keepalive(conn))
        bad = 0
        try:
            while True:
                text = await self._receive(conn)
                conn.last_seen = time.time()
                try:
                    msg = parse_device_message(text)
                except ProtocolError as e:
                    bad += 1
                    log.warning("bad frame from %s: %s", device.name, str(e)[:120])
                    if bad >= MAX_BAD_FRAMES:
                        await self._close_quietly(conn, 4400)
                        return
                    continue
                if isinstance(msg, Result):
                    fut = conn.pending.pop(msg.id, None)
                    if fut is not None and not fut.done():
                        fut.set_result(msg)
                elif isinstance(msg, Ask):
                    self._start_ask(conn, msg)
                elif isinstance(msg, Audio):
                    self._on_audio(conn, msg)
                elif isinstance(msg, Image):
                    self._on_image(conn, msg)
                elif isinstance(msg, Decision):
                    self._start_decision(conn, msg)
                elif isinstance(msg, Event):
                    conn.events.append(msg)
                    if msg.name == "battery":
                        conn.last_battery = msg.payload
                # Pong and repeated Hello need no action; last_seen already updated.
        except Exception as e:  # noqa: BLE001 - disconnects surface as various exceptions
            log.info("device %s disconnected: %s%s", device.name, type(e).__name__, f" ({e})" if str(e) else "")
        finally:
            pinger.cancel()
            conn.dead.set()
            for entry in list(conn.audio.values()):
                if len(entry) >= 5 and entry[4] is not None:
                    entry[4].cancel()
            conn.audio.clear()
            if self.conns.get(device.device_id) is conn:
                del self.conns[device.device_id]
            self._fail_pending(conn, ErrorCode.OFFLINE, "device disconnected")
            await self._close_quietly(conn, 1011)   # release the transport even when the peer is gone

    async def _receive(self, conn: DeviceConn) -> str:
        """Next text frame, or raise ConnectionError as soon as the link is marked dead or silent for DEAD_AFTER_S.

        A half-open TCP connection never errors on its own, so a bare `await ws.receive_text()` can block for days.
        """
        if conn.dead.is_set():
            raise ConnectionError("link marked dead")
        recv = asyncio.ensure_future(conn.ws.receive_text())
        dead = asyncio.ensure_future(conn.dead.wait())
        try:
            await asyncio.wait({recv, dead}, timeout=DEAD_AFTER_S, return_when=asyncio.FIRST_COMPLETED)
            if recv.done():
                return recv.result()
            if dead.done():
                raise ConnectionError("link marked dead")
            raise ConnectionError(f"no frame for {DEAD_AFTER_S}s")
        finally:
            for t in (recv, dead):
                if not t.done():
                    t.cancel()

    @staticmethod
    async def _close_quietly(conn: DeviceConn, code: int) -> None:
        if conn.closed:   # the first close code wins
            return
        conn.closed = True
        try:
            await asyncio.wait_for(conn.ws.close(code), CLOSE_TIMEOUT_S)
        except Exception:  # noqa: BLE001 - peer gone, already closed, or the wait timed out
            pass

    def _mark_dead(self, conn: DeviceConn, reason: str) -> None:
        """Take a broken connection out of service now: offline for callers, pending calls failed, receive loop woken."""
        if not conn.dead.is_set():
            log.info("device %s link dead: %s", conn.device.name, reason)
        conn.dead.set()
        if self.conns.get(conn.device.device_id) is conn:
            del self.conns[conn.device.device_id]
        self._fail_pending(conn, ErrorCode.OFFLINE, reason)

    @staticmethod
    async def _send_text(conn: DeviceConn, text: str) -> None:
        await asyncio.wait_for(conn.ws.send_text(text), SEND_TIMEOUT_S)

    def _start_ask(self, conn: DeviceConn, msg: Ask) -> None:
        if len(conn.asks) >= MAX_ASKS:
            asyncio.create_task(self._send(conn, Answer(id=msg.id, done=True, error="busy")))
            return
        task = asyncio.create_task(self._run_ask(conn, msg))
        conn.asks.add(task)
        task.add_done_callback(conn.asks.discard)

    # ---- approval cards: the owner's tap on a notification or card is forwarded to the shell, which decides what it may do

    def _start_decision(self, conn: DeviceConn, msg: Decision) -> None:
        if len(conn.decisions) >= MAX_DECISIONS:
            asyncio.create_task(self._send(conn, DecisionResult(askId=msg.askId, ok=False, error="busy")))
            return
        task = asyncio.create_task(self._run_decision(conn, msg))
        conn.decisions.add(task)
        task.add_done_callback(conn.decisions.discard)

    async def _run_decision(self, conn: DeviceConn, msg: Decision) -> None:
        t0 = time.monotonic()
        result = DecisionResult(askId=msg.askId, ok=False, error="shell unavailable")
        status, confirmed = "unavailable", None
        try:
            r = await self.neon.decide(msg.askId, msg.choice, msg.via)
            outcome = str(r.get("outcome") or "")[:20]
            result = DecisionResult(askId=msg.askId, ok=True, outcome=outcome or None)
            status, confirmed = "ok", outcome in ("done", "error")   # approved only if the action was really released
        except assist.NeonRefused as e:
            result = DecisionResult(askId=msg.askId, ok=False, error=e.message[:120] or f"shell answered {e.status}")
            status, confirmed = f"refused_{e.status}", False
        except assist.NeonUnavailable as e:
            log.warning("decision for %s not delivered: %s", msg.askId, e)
        except Exception as e:  # noqa: BLE001 - never let a bad shell reply kill the device loop
            log.warning("decision for %s failed: %s", msg.askId, type(e).__name__)
            status = "error"
        log.info("decision %s %s via %s: %s", msg.askId, msg.choice, msg.via, status)
        self.audit.record(f"device:{conn.device.name}", conn.device.name, "phone.decision", {"askId": msg.askId, "choice": msg.choice, "via": msg.via},
                          None, confirmed, status, int((time.monotonic() - t0) * 1000))
        await self._send(conn, result)

    @staticmethod
    async def _send(conn: DeviceConn, m) -> None:
        try:
            await Gateway._send_text(conn, dump(m))
        except Exception:  # noqa: BLE001 - phone went away; the app's outbox will offer Retry
            conn.dead.set()

    # ---- shared screen: screenshot in -> local vision model reads it for the question -> Neon answers with that text

    def _on_image(self, conn: DeviceConn, im: Image) -> None:
        try:
            chunk = base64.b64decode(im.data, validate=True)
        except Exception:  # noqa: BLE001
            conn.images.pop(im.id, None)
            return
        now = time.time()
        for k in [k for k, v in conn.images.items() if now - v[2] > IMAGE_TTL_S]:
            del conn.images[k]
        if im.seq == 0:
            while len(conn.images) >= MAX_IMAGES:
                del conn.images[min(conn.images, key=lambda k: conn.images[k][2])]
            conn.images[im.id] = [im.mime, bytearray(), now, False]
        buf = conn.images.get(im.id)
        if buf is None or buf[3]:
            return
        if len(buf[1]) + len(chunk) > MAX_IMAGE_BYTES:
            del conn.images[im.id]
            return
        buf[1] += chunk
        buf[2] = now
        buf[3] = im.last

    async def _with_screen(self, conn: DeviceConn, msg: Ask) -> str:
        """The text to ask Neon: the question alone, or with what the local vision model read off the shared screen. ScreenError if it cannot."""
        if not msg.image:
            return msg.text
        buf = conn.images.get(msg.image)
        if buf is None or not buf[3] or time.time() - buf[2] > IMAGE_TTL_S:
            raise screenmod.ScreenError("screen expired")
        buf[2] = time.time()   # follow-up questions keep the screen alive
        await self._send(conn, Answer(id=msg.id, text="", route="screen"))
        return screenmod.compose(msg.text, await self.vision.describe(bytes(buf[1]), buf[0], msg.text))

    async def _run_ask(self, conn: DeviceConn, msg: Ask, clock: voicemod.TurnClock | None = None) -> None:
        label = None
        speaker = _Speaker(self, conn, msg.id, clock) if msg.speak else None
        if clock:
            clock.mark("ask")
        try:
            try:
                text = await self._with_screen(conn, msg)
            except screenmod.ScreenError as e:
                log.warning("screen could not be read: %s", e)
                await self._send(conn, Answer(id=msg.id, done=True, error="Couldn't read the screen. Tap Share screen and try again."))
                return
            try:  # the same Neon as the desktop chat; if the shell is down, the small local router still answers
                async for label, piece in self.neon.answer(text):
                    if label == "aside":
                        if speaker and piece:
                            await speaker.say(piece)
                        continue
                    if clock and piece:
                        clock.mark("first_piece")
                    await self._send(conn, Answer(id=msg.id, text=piece, route=label if piece == "" else None))
                    if speaker and piece:
                        await speaker.say(piece)
            except assist.NeonUnavailable as e:
                log.warning("shell unavailable (%s); answering locally", e)
                async for label, piece in assist.answer(self.llm, text):
                    if clock and piece:
                        clock.mark("first_piece")
                    await self._send(conn, Answer(id=msg.id, text=piece, route=label if piece == "" else None))
                    if speaker and piece:
                        await speaker.say(piece)
            if speaker:
                await speaker.finish()
            await self._send(conn, Answer(id=msg.id, done=True, route=label))
        except Exception as e:  # noqa: BLE001
            log.warning("ask failed: %s", type(e).__name__)
            if speaker:
                await speaker.finish()
            await self._send(conn, Answer(id=msg.id, done=True, route=label, error="model unavailable"))

    # ---- spoken questions: audio in -> streaming Kyutai STT (or whisper) -> transcript -> answer path, spoken back

    def _on_audio(self, conn: DeviceConn, a: Audio) -> None:
        try:
            chunk = base64.b64decode(a.data, validate=True)
        except Exception:  # noqa: BLE001
            dropped = conn.audio.pop(a.id, None)
            if dropped and len(dropped) >= 5 and dropped[4] is not None:
                dropped[4].cancel()
            asyncio.create_task(self._send(conn, Transcript(id=a.id, error="bad audio")))
            return
        now = time.time()
        for k in [k for k, v in conn.audio.items() if now - v[2] > STALE_AUDIO_S]:
            dropped = conn.audio.pop(k)
            if len(dropped) >= 5 and dropped[4] is not None:
                dropped[4].cancel()
        if a.seq == 0:
            if len(conn.audio) >= MAX_ASKS or len(conn.asks) >= MAX_ASKS:
                asyncio.create_task(self._send(conn, Transcript(id=a.id, error="busy")))
                return
            stream = None
            if hasattr(self.stt, "open_stream"):
                turn_id = a.id

                def _on_eos() -> None:
                    if turn_id in conn.audio and not conn.dead.is_set():
                        asyncio.create_task(self._send(conn, EndOfSpeech(id=turn_id)))

                try:
                    stream = self.stt.open_stream(a.rate, on_eos=_on_eos)
                except TypeError:
                    stream = self.stt.open_stream(a.rate)
            conn.audio[a.id] = [a.rate, bytearray(), now, a.image, stream]
        buf = conn.audio.get(a.id)
        if buf is None:
            return
        if a.image:   # Share screen can be tapped after the first words; the latest id on any frame of the turn wins
            buf[3] = a.image
        if len(buf[1]) + len(chunk) <= MAX_UTTERANCE_BYTES:
            buf[1] += chunk
            if buf[4] is not None and chunk:
                buf[4].feed(chunk)
        if a.last:
            rate, pcm, started, image, stream = conn.audio.pop(a.id)
            task = asyncio.create_task(self._run_voice(conn, a.id, rate, bytes(pcm), image, first_frame_at=started, stream=stream))
            conn.asks.add(task)
            task.add_done_callback(conn.asks.discard)

    async def _run_voice(self, conn: DeviceConn, turn: str, rate: int, pcm: bytes, image: str | None = None, first_frame_at: float | None = None, stream=None) -> None:
        clock = voicemod.TurnClock(turn, audio_s=len(pcm) / 2 / rate if rate else 0.0,   # 16-bit mono
                                   upload_ms=round((time.time() - first_frame_at) * 1000) if first_frame_at else None)
        try:
            if stream is not None:
                try:
                    text = await stream.finish()
                except voicemod.VoiceError as e:
                    fallback = getattr(self.stt, "fallback", None)
                    if fallback is not None and pcm:
                        log.warning("streaming STT failed (%s); falling back to whisper", e)
                        text = await fallback.transcribe(pcm, rate)
                    else:
                        raise
            else:
                text = await self.stt.transcribe(pcm, rate)
        except voicemod.VoiceError as e:
            log.warning("speech recognition failed: %s", e)
            await self._send(conn, Transcript(id=turn, error="speech recognition unavailable"))
            return
        if not text or NOISE_ONLY.match(text):
            await self._send(conn, Transcript(id=turn, text=""))
            return
        clock.mark("stt")
        await self._send(conn, Transcript(id=turn, text=text))
        try:
            await self._run_ask(conn, Ask(id=turn, text=text[:4000], speak=True, image=image), clock)
        finally:
            clock.log()

    async def _keepalive(self, conn: DeviceConn) -> None:
        """Ping every PING_EVERY_S; any failure or DEAD_AFTER_S of silence marks the link dead (offline at once)."""
        try:
            while not conn.dead.is_set():
                await asyncio.sleep(PING_EVERY_S)
                if time.time() - conn.last_seen > DEAD_AFTER_S:
                    self._mark_dead(conn, f"no frame for {DEAD_AFTER_S}s")
                    return
                current = self.store.get(conn.device.device_id)  # CLI revokes from another process; enforce within one ping
                if current is None or current.revoked:
                    self._mark_dead(conn, "revoked")
                    await self._close_quietly(conn, 4401)
                    return
                await self._send_text(conn, dump(Ping(t=int(time.time()))))
        except asyncio.CancelledError:
            raise
        except Exception as e:  # noqa: BLE001 - a failed ping means the socket is gone; never leave the receive loop blocked on it
            self._mark_dead(conn, f"ping failed: {type(e).__name__}")

    async def _drop(self, conn: DeviceConn, reason: str) -> None:
        conn.dead.set()
        try:
            await self._send_text(conn, dump(Bye(reason=reason)))
        except Exception:  # noqa: BLE001
            pass
        await self._close_quietly(conn, 1000)
        self._fail_pending(conn, ErrorCode.OFFLINE, reason)

    @staticmethod
    def _fail_pending(conn: DeviceConn, code: ErrorCode, message: str) -> None:
        for fut in conn.pending.values():
            if not fut.done():
                fut.set_result(Result(id="", ok=False, error={"code": code, "message": message}))
        conn.pending.clear()

    async def disconnect_device(self, device_id: str, reason: str = "revoked") -> None:
        conn = self.conns.pop(device_id, None)
        if conn:
            await self._drop(conn, reason)

    # ------------------------------------------------------------------ tool calls
    def _pick(self, device: str | None) -> DeviceConn | None:
        if device:
            return next((c for c in self.conns.values() if device in (c.device.device_id, c.device.name)), None)
        return next(iter(self.conns.values())) if len(self.conns) == 1 else None

    async def call_tool(self, agent: str, tool: str, args: dict[str, Any] | None, device: str | None = None) -> dict:
        t0 = time.monotonic()

        def done(ok: bool, tier, confirmed, status: str, payload: dict, dev_name: str = device or "-") -> dict:
            self.audit.record(agent, dev_name, tool, args or {}, tier, confirmed, status, int((time.monotonic() - t0) * 1000))
            return payload

        def fail(code: ErrorCode, message: str, tier=None, confirmed=None, dev_name: str = device or "-") -> dict:
            return done(False, tier, confirmed, code.value, {"ok": False, "error": {"code": code.value, "message": message}}, dev_name)

        d = self.policy.decide(agent, tool, args)
        if not d.allowed:
            return fail(d.code, d.reason)
        conn = self._pick(device)
        if conn is None:
            if device is None and len(self.conns) > 1:
                return fail(ErrorCode.BAD_ARGS, "several devices connected; pass device", d.tier)
            return fail(ErrorCode.OFFLINE, "phone is not connected", d.tier)
        name = conn.device.name

        if tool in FRAME_TOOLS:   # an approval card (or its cancel): one frame to the phone, nothing comes back to the caller
            try:
                frame = Approval(**d.args) if tool == "phone.approval" else ApprovalCancel(**d.args)
            except Exception as e:  # noqa: BLE001 - the schema already passed, so this is belt and braces
                return fail(ErrorCode.BAD_ARGS, str(e)[:200], d.tier, None, name)
            try:
                await self._send_text(conn, dump(frame))
            except Exception:  # noqa: BLE001 - socket died mid-send
                self._mark_dead(conn, "send failed")
                return fail(ErrorCode.OFFLINE, "phone is not connected", d.tier, None, name)
            return done(True, d.tier, None, "ok", {"ok": True, "data": {"sent": True}}, name)

        call_id = str(uuid.uuid4())
        deadline = CONFIRM_DEADLINE_MS if d.tier == "confirm" else AUTO_DEADLINE_MS
        fut: asyncio.Future = asyncio.get_running_loop().create_future()
        conn.pending[call_id] = fut
        summary = f"{agent} wants to run {tool}"
        try:
            await self._send_text(conn, dump(Call(id=call_id, tool=tool, args=d.args, tier=d.tier, deadline_ms=deadline, agent=agent, summary=summary)))
            res: Result = await asyncio.wait_for(fut, deadline / 1000 + 2)
        except asyncio.TimeoutError:
            conn.pending.pop(call_id, None)
            return fail(ErrorCode.TIMEOUT, "phone did not answer in time", d.tier, False if d.tier == "confirm" else None, name)
        except Exception:  # noqa: BLE001 - socket died mid-send: take it out of service so the next call is a clean "offline"
            conn.pending.pop(call_id, None)
            self._mark_dead(conn, "send failed")
            return fail(ErrorCode.OFFLINE, "phone is not connected", d.tier, None, name)

        # Confirmation bookkeeping: approved if it ran, declined/timed out if refused, unknown otherwise.
        confirmed = None
        if d.tier == "confirm":
            if res.ok:
                confirmed = True
            elif res.error and res.error.code in (ErrorCode.DENIED, ErrorCode.TIMEOUT):
                confirmed = False
        if res.ok:
            if len(json.dumps(res.data)) > MAX_RESULT_BYTES:
                return fail(ErrorCode.INTERNAL, "device result too large", d.tier, confirmed, name)
            return done(True, d.tier, confirmed, "ok", {"ok": True, "data": res.data}, name)
        return done(False, d.tier, confirmed, res.error.code.value,
                    {"ok": False, "error": {"code": res.error.code.value, "message": res.error.message[:300]}}, name)

    # ------------------------------------------------------------------ status
    def status(self) -> list[dict]:
        now = time.time()
        return [
            {"device": c.device.name, "app_version": c.app_version, "connected_s": int(now - c.connected_at),
             "last_seen_s": int(now - c.last_seen), "battery": c.last_battery, "capabilities": c.capabilities}
            for c in self.conns.values()
        ]


class _Speaker:
    """Turns the reply text into `speech` frames, one piece at a time in order, and falls back cleanly (error frame) if the voice fails."""

    def __init__(self, gw: Gateway, conn: DeviceConn, turn: str, clock: voicemod.TurnClock | None = None):
        self.gw, self.conn, self.turn, self.seq, self.failed, self.clock = gw, conn, turn, 0, False, clock

    async def say(self, text: str) -> None:
        if self.failed:
            return
        asked, first = time.monotonic(), True
        try:
            async for pcm in self.gw.tts.stream(text):
                if first and self.clock:
                    first = False
                    self.clock.mark("tts_byte")
                    self.clock.piece_first_byte(time.monotonic() - asked)
                await self.gw._send(self.conn, Speech(id=self.turn, seq=self.seq, rate=voicemod.TTS_RATE, data=base64.b64encode(pcm).decode()))
                if self.clock:
                    self.clock.mark("speech")
                self.seq += 1
        except voicemod.VoiceError as e:
            log.warning("speech synthesis failed: %s", e)
            self.failed = True
            await self.gw._send(self.conn, Speech(id=self.turn, seq=self.seq, rate=voicemod.TTS_RATE, done=True, error="voice unavailable"))

    async def finish(self) -> None:
        if not self.failed:
            await self.gw._send(self.conn, Speech(id=self.turn, seq=self.seq, rate=voicemod.TTS_RATE, done=True))
