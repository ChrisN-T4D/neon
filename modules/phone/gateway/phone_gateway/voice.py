"""Voice for the phone assistant: speech in (Kyutai streaming STT over WebSocket/msgpack, or Wyoming faster-whisper fallback)
and speech out (ElevenLabs over a reused HTTP connection). Both are small, replaceable classes so the gateway can be tested
with fakes. Audio is raw 16-bit mono PCM everywhere."""
from __future__ import annotations

import array
import asyncio
import json
import logging
import os
import sys
import time
from typing import AsyncIterator, Callable, Protocol
from urllib.parse import urlsplit, urlunsplit

import httpx
import msgpack
import websockets

log = logging.getLogger("phone_gateway")

# Speech to text: Kyutai streaming STT (KYUTAI_STT_URL) is preferred when configured; otherwise Wyoming faster-whisper
# (WHISPER_HOST direct TCP or WHISPER_SSH_HOST via `ssh -W`). Neither set = voice input is not set up.
KYUTAI_STT_URL = os.environ.get("KYUTAI_STT_URL", "")
KYUTAI_STT_API_KEY = os.environ.get("KYUTAI_STT_API_KEY", "public_token")
KYUTAI_SAMPLE_RATE = 24000
KYUTAI_FRAME_SAMPLES = 1920   # 80 ms at 24 kHz (moshi-server step size)
KYUTAI_PAUSE_HEAD = int(os.environ.get("KYUTAI_PAUSE_HEAD", "2"))          # 0=0.5s, 1=1.0s, 2=2.0s, 3=3.0s
KYUTAI_PAUSE_THRESHOLD = float(os.environ.get("KYUTAI_PAUSE_THRESHOLD", "0.5"))

WHISPER_HOST = os.environ.get("WHISPER_HOST", "")
WHISPER_SSH_HOST = os.environ.get("WHISPER_SSH_HOST", "")
WHISPER_PORT = os.environ.get("WHISPER_PORT", "10301")
ELEVEN_KEY_FILE = os.environ.get("ELEVENLABS_KEY_FILE", os.path.expanduser("~/.config/phone-gateway/elevenlabs.key"))
ELEVEN_VOICE = os.environ.get("ELEVENLABS_VOICE_ID", "ZKQhzsao5H9Ns4U0tuWt")
ELEVEN_MODEL = os.environ.get("ELEVENLABS_MODEL_ID", "eleven_v4_turbo")
TTS_RATE = 24000          # pcm_24000
MAX_SPEECH_CHARS = 1500   # a long reply is spoken in part; the full text is always on the screen


class STT(Protocol):
    async def transcribe(self, pcm: bytes, rate: int) -> str: ...


class TTS(Protocol):
    def stream(self, text: str) -> AsyncIterator[bytes]: ...


class VoiceError(Exception):
    """Speech in or out failed; the app falls back (type or the phone's own voice)."""


class TurnClock:
    """Times the hops of one spoken turn, so we can see where the seconds go before changing anything. Each hop is marked once on the
    monotonic clock and the turn is logged as one `voice-timing` line (journalctl --user -u phone-gateway | grep voice-timing).
    The clock starts when the last audio frame arrives. Two waits are outside it: the phone's own end-of-speech silence (Vad.kt, 1000 ms)
    before that frame is sent, and the phone's playback start after the first `speech` frame. Hops, in order:
      audio_s      length of the clip, trailing silence included
      upload_ms    first audio frame to last audio frame (how long the clip took to arrive)
      stt_ms       last frame to the whisper transcript
      neon_ms      transcript sent to the first text piece back from the shell (engine start, first words, and the wait for a whole sentence)
      tts_ms       that piece handed to the voice to its first audio bytes
      first_audio_ms  last frame to the first `speech` frame sent to the phone: the number to beat
      total_ms     last frame to the turn finished
      tts_each     first-byte time of every spoken piece, in order (the first opens a connection, so does every one after it today)"""

    def __init__(self, turn: str, audio_s: float = 0.0, upload_ms: int | None = None):
        self.turn, self.audio_s, self.upload_ms = turn, audio_s, upload_ms
        self.marks: dict[str, float] = {"last_frame": time.monotonic()}
        self.tts_each: list[int] = []

    def mark(self, name: str) -> None:
        self.marks.setdefault(name, time.monotonic())

    def piece_first_byte(self, seconds: float) -> None:
        self.tts_each.append(round(seconds * 1000))

    def _ms(self, a: str, b: str) -> int | None:
        return round((self.marks[b] - self.marks[a]) * 1000) if a in self.marks and b in self.marks else None

    def fields(self) -> dict:
        m = self._ms
        out = {"audio_s": round(self.audio_s, 1), "upload_ms": self.upload_ms, "stt_ms": m("last_frame", "stt"), "neon_ms": m("ask", "first_piece"),
               "tts_ms": m("first_piece", "tts_byte"), "first_audio_ms": m("last_frame", "speech"), "total_ms": m("last_frame", "done")}
        return {k: v for k, v in out.items() if v is not None}

    def log(self) -> None:
        self.mark("done")
        parts = [f"{k}={v}" for k, v in self.fields().items()]
        if self.tts_each:
            parts.append("tts_each=" + ",".join(str(x) for x in self.tts_each))
        log.info("voice-timing turn=%s %s", self.turn[:8], " ".join(parts))


def _event(kind: str, data: dict | None = None, payload: bytes = b"") -> bytes:
    h: dict = {"type": kind}
    if data is not None:
        h["data"] = data
    if payload:
        h["payload_length"] = len(payload)
    return json.dumps(h).encode() + b"\n" + payload


class WyomingWhisper:
    """One short-lived connection per utterance: transcribe, audio-start, chunks, audio-stop, then wait for the transcript."""

    def __init__(self, host: str = WHISPER_SSH_HOST, port: str = WHISPER_PORT, timeout_s: float = 30.0, direct: str = WHISPER_HOST):
        self.host, self.port, self.timeout_s, self.direct = host, port, timeout_s, direct

    async def _open(self):
        if self.direct:  # a plain TCP connection, shaped like the ssh process the rest of this class reads and writes
            r, w = await asyncio.open_connection(self.direct, int(self.port))
            class Conn:
                stdin, stdout, stderr, returncode = w, r, None, None
                def kill(self): w.close()
                async def wait(self): pass
            return Conn()
        if not self.host:
            raise VoiceError("voice input is not set up on this Neon (no speech-to-text server)")
        return await asyncio.create_subprocess_exec(
            "ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", "-W", f"127.0.0.1:{self.port}", self.host,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
        )

    async def transcribe(self, pcm: bytes, rate: int) -> str:
        if not pcm:
            return ""
        try:
            return await self._transcribe_once(pcm, rate)
        except VoiceError as e:  # the ssh hop drops now and then: one more try before giving up
            log.warning("whisper attempt 1 failed (%s); retrying", e)
            await asyncio.sleep(0.5)
            return await self._transcribe_once(pcm, rate)

    async def _transcribe_once(self, pcm: bytes, rate: int) -> str:
        try:
            p = await self._open()
        except OSError as e:
            raise VoiceError("could not start ssh to the whisper host") from e
        try:
            fmt = {"rate": rate, "width": 2, "channels": 1}
            w = p.stdin
            w.write(_event("transcribe", {"language": "en"}))
            w.write(_event("audio-start", fmt))
            for i in range(0, len(pcm), 4096):
                w.write(_event("audio-chunk", fmt, pcm[i:i + 4096]))
            w.write(_event("audio-stop"))
            await w.drain()
            return await asyncio.wait_for(self._read_transcript(p.stdout), self.timeout_s)
        except (asyncio.TimeoutError, OSError, json.JSONDecodeError, asyncio.IncompleteReadError, VoiceError) as e:
            err = ""
            try:
                p.kill()
                err = (await asyncio.wait_for(p.stderr.read(), 2)).decode("utf-8", "replace").strip()[-300:]
            except Exception:  # noqa: BLE001
                pass
            raise VoiceError(f"whisper failed: {type(e).__name__} {e}; ssh said: {err or 'nothing'}; rc={p.returncode}") from e
        finally:
            try:
                p.kill()
            except ProcessLookupError:
                pass
            await p.wait()

    @staticmethod
    async def _read_transcript(r: asyncio.StreamReader) -> str:
        while True:
            line = await r.readline()
            if not line:
                raise VoiceError("whisper closed the connection")
            h = json.loads(line)
            data = h.get("data") or {}
            if h.get("data_length"):  # newer Wyoming versions send the event data as a separate block
                data = {**data, **json.loads(await r.readexactly(h["data_length"]))}
            if h.get("payload_length"):
                await r.readexactly(h["payload_length"])
            if h.get("type") == "transcript":
                return str(data.get("text") or "").strip()


def _normalize_kyutai_url(url: str) -> str:
    url = url.strip()
    if not url:
        return ""
    parts = urlsplit(url)
    path = parts.path if parts.path and parts.path != "/" else "/api/asr-streaming"
    return urlunsplit((parts.scheme, parts.netloc, path, parts.query, parts.fragment))


class StreamingResampler:
    """Convert little-endian 16-bit mono PCM chunks at `in_rate` into float32 samples in [-1, 1) at `out_rate`."""

    def __init__(self, in_rate: int, out_rate: int = KYUTAI_SAMPLE_RATE):
        self.in_rate = int(in_rate)
        self.out_rate = int(out_rate)
        self._step = self.in_rate / self.out_rate if self.out_rate else 1.0
        self._byte_carry = b""
        self._prev: float | None = None
        self._pos = 0.0

    def feed(self, pcm: bytes) -> list[float]:
        if not pcm:
            return []
        raw = self._byte_carry + pcm
        usable = len(raw) - (len(raw) % 2)
        self._byte_carry = raw[usable:]
        if usable == 0:
            return []
        arr = array.array("h")
        arr.frombytes(raw[:usable])
        if sys.byteorder != "little":
            arr.byteswap()
        samples = [s / 32768.0 for s in arr]
        if self.in_rate == self.out_rate:
            return samples
        if self._prev is not None:
            buf = [self._prev]
            buf.extend(samples)
        else:
            buf = samples
        last = len(buf) - 1
        out: list[float] = []
        pos = self._pos
        step = self._step
        while pos < last:
            i = int(pos)
            frac = pos - i
            out.append(buf[i] + (buf[i + 1] - buf[i]) * frac)
            pos += step
        self._prev = buf[-1]
        self._pos = pos - last
        return out

    def flush(self) -> list[float]:
        if self.in_rate == self.out_rate or self._prev is None:
            return []
        tail = [self._prev] if self._pos <= 0.5 else []
        self._prev = None
        self._pos = 0.0
        return tail


class KyutaiStream:
    """One live streaming utterance over Kyutai moshi-server WebSocket + msgpack."""

    def __init__(
        self,
        url: str,
        api_key: str,
        rate: int,
        pause_head: int = KYUTAI_PAUSE_HEAD,
        pause_threshold: float = KYUTAI_PAUSE_THRESHOLD,
        timeout_s: float = 15.0,
        on_eos: Callable[[], None] | None = None,
        connect=None,
    ):
        self.url = _normalize_kyutai_url(url)
        self.api_key = api_key
        self.rate = rate
        self.pause_head = pause_head
        self.pause_threshold = pause_threshold
        self.timeout_s = timeout_s
        self._on_eos = on_eos
        self._connect = connect or websockets.connect
        self._resampler = StreamingResampler(rate, KYUTAI_SAMPLE_RATE)
        self._buf: list[float] = []
        self._q: asyncio.Queue[list[float] | None] = asyncio.Queue()
        self._words: list[str] = []
        self._speech_seen = False
        self._sent_audio = False
        self._finished = False
        self._cancelled = False
        self._marker_seen = asyncio.Event()
        self.eos_triggered = False
        self.eos_at: float | None = None
        self._task: asyncio.Task | None = None
        try:
            asyncio.get_running_loop()
            self._task = asyncio.create_task(self._run())
        except RuntimeError:
            self._task = None

    def _ensure_started(self) -> None:
        if self._task is None and not self._cancelled:
            self._task = asyncio.create_task(self._run())

    def feed(self, pcm: bytes) -> None:
        if self._finished or self._cancelled or not pcm:
            return
        self._ensure_started()
        floats = self._resampler.feed(pcm)
        if not floats:
            return
        self._buf.extend(floats)
        while len(self._buf) >= KYUTAI_FRAME_SAMPLES:
            frame = self._buf[:KYUTAI_FRAME_SAMPLES]
            del self._buf[:KYUTAI_FRAME_SAMPLES]
            self._sent_audio = True
            self._q.put_nowait(frame)

    async def finish(self) -> str:
        if self._cancelled:
            return ""
        self._ensure_started()
        if not self._finished:
            self._finished = True
            tail = self._resampler.flush()
            if tail:
                self._buf.extend(tail)
            if self._buf:
                pad = KYUTAI_FRAME_SAMPLES - (len(self._buf) % KYUTAI_FRAME_SAMPLES)
                if pad < KYUTAI_FRAME_SAMPLES:
                    self._buf.extend([0.0] * pad)
                while len(self._buf) >= KYUTAI_FRAME_SAMPLES:
                    frame = self._buf[:KYUTAI_FRAME_SAMPLES]
                    del self._buf[:KYUTAI_FRAME_SAMPLES]
                    self._sent_audio = True
                    self._q.put_nowait(frame)
            self._q.put_nowait(None)
        assert self._task is not None
        try:
            return await asyncio.wait_for(self._task, self.timeout_s)
        except asyncio.TimeoutError as e:
            self.cancel()
            raise VoiceError("Kyutai STT timed out waiting for transcript") from e

    def cancel(self) -> None:
        self._cancelled = True
        if self._task is not None and not self._task.done():
            self._task.cancel()

    async def _run(self) -> str:
        if not self.url:
            raise VoiceError("voice input is not set up on this Neon (no Kyutai STT URL)")
        headers = {"kyutai-api-key": self.api_key} if self.api_key else {}
        try:
            async with self._connect(self.url, additional_headers=headers, open_timeout=5) as ws:
                recv_task = asyncio.create_task(self._receiver(ws))
                send_task = asyncio.create_task(self._sender(ws))
                try:
                    await recv_task
                finally:
                    if not send_task.done():
                        send_task.cancel()
                    await asyncio.gather(send_task, return_exceptions=True)
        except asyncio.CancelledError:
            raise
        except VoiceError:
            raise
        except Exception as e:  # noqa: BLE001
            raise VoiceError(f"Kyutai STT failed: {type(e).__name__} {e}") from e
        return " ".join(self._words).strip()

    async def _sender(self, ws) -> None:
        sent_any = False
        while True:
            frame = await self._q.get()
            if frame is None:
                break
            sent_any = True
            await ws.send(msgpack.packb({"type": "Audio", "pcm": frame}, use_bin_type=True, use_single_float=True))
        if not sent_any:
            self._marker_seen.set()
            await ws.close()
            return
        await ws.send(msgpack.packb({"type": "Marker", "id": 0}, use_bin_type=True, use_single_float=True))
        # stt-1b-en_fr has a 0.48 s (6-token) delay; stream trailing silence frames until the server echoes Marker back.
        silence = msgpack.packb({"type": "Audio", "pcm": [0.0] * KYUTAI_FRAME_SAMPLES}, use_bin_type=True, use_single_float=True)
        for i in range(40):  # up to 3.2 s of trailing silence if needed
            if self._marker_seen.is_set():
                break
            await ws.send(silence)
            if i >= 10:
                await asyncio.sleep(0.01)

    async def _receiver(self, ws) -> None:
        async for raw in ws:
            if isinstance(raw, str):
                continue
            data = msgpack.unpackb(raw, raw=False)
            if not isinstance(data, dict):
                continue
            kind = data.get("type")
            if kind == "Word":
                word = str(data.get("text") or "").strip()
                if word:
                    self._words.append(word)
                    self._speech_seen = True
            elif kind == "Step":
                prs = data.get("prs")
                if (
                    self._speech_seen
                    and not self.eos_triggered
                    and isinstance(prs, (list, tuple))
                    and 0 <= self.pause_head < len(prs)
                    and float(prs[self.pause_head]) > self.pause_threshold
                ):
                    self.eos_triggered = True
                    self.eos_at = time.monotonic()
                    if self._on_eos is not None:
                        try:
                            self._on_eos()
                        except Exception:  # noqa: BLE001
                            pass
            elif kind == "Marker":
                self._marker_seen.set()
                break


class KyutaiSTT:
    """Streaming speech-to-text against Kyutai moshi-server (ws://<host>:10302/api/asr-streaming)."""

    def __init__(
        self,
        url: str = KYUTAI_STT_URL,
        api_key: str = KYUTAI_STT_API_KEY,
        pause_head: int = KYUTAI_PAUSE_HEAD,
        pause_threshold: float = KYUTAI_PAUSE_THRESHOLD,
        timeout_s: float = 15.0,
        fallback: STT | None = None,
        connect=None,
    ):
        self.url = _normalize_kyutai_url(url)
        self.api_key = api_key
        self.pause_head = pause_head
        self.pause_threshold = pause_threshold
        self.timeout_s = timeout_s
        self.fallback = fallback
        self._connect = connect

    def open_stream(self, rate: int, on_eos: Callable[[], None] | None = None) -> KyutaiStream:
        return KyutaiStream(
            url=self.url,
            api_key=self.api_key,
            rate=rate,
            pause_head=self.pause_head,
            pause_threshold=self.pause_threshold,
            timeout_s=self.timeout_s,
            on_eos=on_eos,
            connect=self._connect,
        )

    async def transcribe(self, pcm: bytes, rate: int) -> str:
        if not pcm:
            return ""
        stream = self.open_stream(rate)
        stream.feed(pcm)
        try:
            return await stream.finish()
        except VoiceError as e:
            if self.fallback is not None:
                log.warning("Kyutai STT failed (%s); falling back to whisper", e)
                return await self.fallback.transcribe(pcm, rate)
            raise


def default_stt() -> STT:
    kyutai_url = os.environ.get("KYUTAI_STT_URL", KYUTAI_STT_URL).strip()
    if kyutai_url:
        whisper_host = os.environ.get("WHISPER_HOST", WHISPER_HOST).strip()
        whisper_ssh = os.environ.get("WHISPER_SSH_HOST", WHISPER_SSH_HOST).strip()
        fallback = WyomingWhisper(host=whisper_ssh, direct=whisper_host) if (whisper_host or whisper_ssh) else None
        return KyutaiSTT(
            url=kyutai_url,
            api_key=os.environ.get("KYUTAI_STT_API_KEY", KYUTAI_STT_API_KEY),
            pause_head=int(os.environ.get("KYUTAI_PAUSE_HEAD", str(KYUTAI_PAUSE_HEAD))),
            pause_threshold=float(os.environ.get("KYUTAI_PAUSE_THRESHOLD", str(KYUTAI_PAUSE_THRESHOLD))),
            fallback=fallback,
        )
    return WyomingWhisper()


class ElevenLabs:
    def __init__(self, key_file: str = ELEVEN_KEY_FILE, voice: str = ELEVEN_VOICE, model: str = ELEVEN_MODEL):
        self.key_file, self.voice, self.model = key_file, voice, model
        self._client: httpx.AsyncClient | None = None

    def available(self) -> bool:
        return os.path.exists(self.key_file)

    def _get_client(self) -> httpx.AsyncClient:
        if self._client is None or self._client.is_closed:
            self._client = httpx.AsyncClient(timeout=httpx.Timeout(30, connect=5))
        return self._client

    async def aclose(self) -> None:
        if self._client is not None and not self._client.is_closed:
            await self._client.aclose()
        self._client = None

    async def stream(self, text: str, transport: httpx.AsyncBaseTransport | None = None) -> AsyncIterator[bytes]:
        try:
            key = open(self.key_file).read().strip()
        except OSError as e:
            raise VoiceError("no ElevenLabs key") from e
        text = text.strip()[:MAX_SPEECH_CHARS]
        if not text:
            return
        url = f"https://api.elevenlabs.io/v1/text-to-speech/{self.voice}/stream?output_format=pcm_{TTS_RATE}"
        client = httpx.AsyncClient(timeout=httpx.Timeout(30, connect=5), transport=transport) if transport is not None else self._get_client()
        try:
            async with client.stream("POST", url, headers={"xi-api-key": key}, json={"text": text, "model_id": self.model}) as r:
                if r.status_code != 200:
                    raise VoiceError(f"ElevenLabs answered {r.status_code}")
                carry = b""
                async for chunk in r.aiter_bytes(8192):
                    buf = carry + chunk
                    keep = len(buf) - (len(buf) % 2)  # whole 16-bit samples only
                    carry = buf[keep:]
                    if keep:
                        yield buf[:keep]
        except httpx.TransportError as e:
            raise VoiceError(f"ElevenLabs unreachable: {type(e).__name__}") from e
        finally:
            if transport is not None:
                await client.aclose()
