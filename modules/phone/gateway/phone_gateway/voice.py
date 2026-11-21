"""Voice for the phone assistant: speech in (a whisper server over the Wyoming protocol: WHISPER_HOST, or through ssh when it listens
on that host's loopback only) and speech out (ElevenLabs, with the same voice and model as Neon talk). Both are small, replaceable classes so the
gateway can be tested with fakes. Audio is raw 16-bit mono PCM everywhere."""
from __future__ import annotations

import asyncio
import json
import logging
import os
from typing import AsyncIterator, Protocol

import httpx

log = logging.getLogger("phone_gateway")

# Speech to text: a Wyoming (faster-whisper) server. WHISPER_HOST connects to it directly (Neon's Docker stack); WHISPER_SSH_HOST reaches it
# through `ssh -W` on that host (a lab where it listens on loopback). Neither set = voice input is not set up (the app falls back to typing).
WHISPER_HOST = os.environ.get("WHISPER_HOST", "")
WHISPER_SSH_HOST = os.environ.get("WHISPER_SSH_HOST", "")
WHISPER_PORT = os.environ.get("WHISPER_PORT", "10301")
ELEVEN_KEY_FILE = os.environ.get("ELEVENLABS_KEY_FILE", os.path.expanduser("~/.config/phone-gateway/elevenlabs.key"))
ELEVEN_VOICE = os.environ.get("ELEVENLABS_VOICE_ID", "ZKQhzsao5H9Ns4U0tuWt")
ELEVEN_MODEL = os.environ.get("ELEVENLABS_MODEL_ID", "eleven_flash_v2_5")
TTS_RATE = 24000          # pcm_24000
MAX_SPEECH_CHARS = 1500   # a long reply is spoken in part; the full text is always on the screen


class STT(Protocol):
    async def transcribe(self, pcm: bytes, rate: int) -> str: ...


class TTS(Protocol):
    def stream(self, text: str) -> AsyncIterator[bytes]: ...


class VoiceError(Exception):
    """Speech in or out failed; the app falls back (type or the phone's own voice)."""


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


class ElevenLabs:
    def __init__(self, key_file: str = ELEVEN_KEY_FILE, voice: str = ELEVEN_VOICE, model: str = ELEVEN_MODEL):
        self.key_file, self.voice, self.model = key_file, voice, model

    def available(self) -> bool:
        return os.path.exists(self.key_file)

    async def stream(self, text: str, transport: httpx.AsyncBaseTransport | None = None) -> AsyncIterator[bytes]:
        try:
            key = open(self.key_file).read().strip()
        except OSError as e:
            raise VoiceError("no ElevenLabs key") from e
        text = text.strip()[:MAX_SPEECH_CHARS]
        if not text:
            return
        url = f"https://api.elevenlabs.io/v1/text-to-speech/{self.voice}/stream?output_format=pcm_{TTS_RATE}"
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(30, connect=5), transport=transport) as c:
                async with c.stream("POST", url, headers={"xi-api-key": key}, json={"text": text, "model_id": self.model}) as r:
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
