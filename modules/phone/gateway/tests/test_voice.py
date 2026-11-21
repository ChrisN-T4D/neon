import asyncio
import base64
import json

import httpx
import pytest

from phone_gateway import voice
from phone_gateway.gateway import Gateway
from test_gateway import connect, env, wait_connected  # noqa: F401  (the fake phone and gateway fixtures)

pytestmark = pytest.mark.asyncio


class FakeNeon:
    def __init__(self, pieces=("Done, ", "reminder set.")):
        self.pieces, self.asked = pieces, []

    async def answer(self, text):
        self.asked.append(text)
        yield "neon", ""
        for p in self.pieces:
            yield "neon", p


class FakeSTT:
    def __init__(self, text="remind me in ten minutes", error=False):
        self.text, self.error, self.heard = text, error, []

    async def transcribe(self, pcm, rate):
        self.heard.append((len(pcm), rate))
        if self.error:
            raise voice.VoiceError("down")
        return self.text


class FakeTTS:
    def __init__(self, fail=False):
        self.fail, self.said = fail, []

    async def stream(self, text):
        self.said.append(text)
        if self.fail:
            raise voice.VoiceError("down")
        yield b"\x01\x00" * 100
        yield b"\x02\x00" * 100


def b64(b): return base64.b64encode(b).decode()


async def drain(ws, until, n=60):
    out = []
    for _ in range(n):
        m = await asyncio.wait_for(ws.sent.get(), 3)
        out.append(m)
        if until(m):
            return out
    raise AssertionError(f"never saw the end: {out[-3:]}")


def audio(turn, seq, pcm, last=False, rate=16000):
    return {"v": 1, "type": "audio", "id": turn, "seq": seq, "rate": rate, "data": b64(pcm), "last": last}


async def test_spoken_question_is_transcribed_answered_and_spoken(env):
    gw, store, audit, key, dev = env
    gw.neon, gw.stt, gw.tts = FakeNeon(), FakeSTT(), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw)
    await ws.sent.get()  # ready
    ws.feed(audio("t1", 0, b"\x00\x01" * 800)); ws.feed(audio("t1", 1, b"\x00\x01" * 400, last=True))
    frames = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    types = [f["type"] for f in frames]
    assert types[0] == "transcript" and frames[0]["text"] == "remind me in ten minutes"
    assert gw.stt.heard == [(2400, 16000)], "both chunks were joined before transcribing"
    assert gw.neon.asked == ["remind me in ten minutes"]
    assert [f["text"] for f in frames if f["type"] == "answer" and f["text"]] == ["Done, ", "reminder set."]
    speech = [f for f in frames if f["type"] == "speech"]
    assert gw.tts.said == ["Done, ", "reminder set."] and speech[-1]["done"] is True and not speech[-1].get("error")
    assert all(f["rate"] == 24000 for f in speech) and base64.b64decode(speech[0]["data"]) == b"\x01\x00" * 100
    assert [f["seq"] for f in speech] == list(range(len(speech))), "audio is numbered in order"
    ws.feed({"v": 1, "type": "bye"}); await ws.close(); await task


async def test_silence_and_whisper_hallucinations_are_not_asked(env):
    gw, store, audit, key, dev = env
    gw.neon, gw.tts = FakeNeon(), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()
    for n, said in enumerate(["", "Thank you.", " you "]):
        gw.stt = FakeSTT(said)
        ws.feed(audio(f"s{n}", 0, b"\x00\x00" * 100, last=True))
        m = await asyncio.wait_for(ws.sent.get(), 3)
        assert m["type"] == "transcript" and m["text"] == "" and not m.get("error")
    assert gw.neon.asked == [], "nothing was sent to Neon"
    await ws.close(); await task


async def test_speech_recognition_down_is_reported_not_fatal(env):
    gw, store, audit, key, dev = env
    gw.neon, gw.stt, gw.tts = FakeNeon(), FakeSTT(error=True), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()
    ws.feed(audio("e1", 0, b"\x00\x00" * 100, last=True))
    m = await asyncio.wait_for(ws.sent.get(), 3)
    assert m["type"] == "transcript" and m["error"] == "speech recognition unavailable" and gw.neon.asked == []
    await ws.close(); await task


async def test_voice_failure_falls_back_to_text_with_a_clear_error_frame(env):
    gw, store, audit, key, dev = env
    gw.neon, gw.stt, gw.tts = FakeNeon(), FakeSTT(), FakeTTS(fail=True)
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()
    ws.feed(audio("f1", 0, b"\x00\x00" * 100, last=True))
    frames = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    speech = [f for f in frames if f["type"] == "speech"]
    assert len(speech) == 1 and speech[0]["done"] and speech[0]["error"] == "voice unavailable", "one error frame, not one per piece"
    assert "".join(f["text"] for f in frames if f["type"] == "answer") == "Done, reminder set.", "the text answer is complete"
    await ws.close(); await task


async def test_typed_ask_is_only_spoken_when_it_asks_for_speech(env):
    gw, store, audit, key, dev = env
    gw.neon, gw.tts = FakeNeon(), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()
    ws.feed({"v": 1, "type": "ask", "id": "a1", "text": "hello"})
    frames = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert not [f for f in frames if f["type"] == "speech"] and gw.tts.said == []
    ws.feed({"v": 1, "type": "ask", "id": "a2", "text": "hello", "speak": True})
    frames = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert [f for f in frames if f["type"] == "speech"][-1]["done"] is True
    await ws.close(); await task


async def test_bad_audio_and_oversized_utterances(env):
    gw, store, audit, key, dev = env
    gw.neon, gw.stt, gw.tts = FakeNeon(), FakeSTT(), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()
    ws.feed({"v": 1, "type": "audio", "id": "b1", "seq": 0, "rate": 16000, "data": "!!!not base64!!!", "last": False})
    m = await asyncio.wait_for(ws.sent.get(), 3)
    assert m["type"] == "transcript" and m["error"] == "bad audio"
    big = b"\x00\x00" * 45_000  # 90 KB per frame (well inside one frame); 24 of them go past the 2 MB utterance cap
    for i in range(23):
        ws.feed(audio("b2", i, big))
    ws.feed(audio("b2", 23, big, last=True))
    await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert gw.stt.heard[0][0] <= 2_000_000, "an overlong utterance is cut, not buffered without limit"
    await ws.close(); await task


async def test_whisper_client_speaks_wyoming_and_reads_the_transcript():
    """WyomingWhisper against a local fake server instead of ssh."""
    got = {}

    async def handle(r, w):
        events = []
        while True:
            h = json.loads(await r.readline())
            if h.get("payload_length"):
                got.setdefault("audio", b""); got["audio"] += await r.readexactly(h["payload_length"])
            events.append(h["type"])
            if h["type"] == "audio-stop":
                break
        got["events"] = events
        body = json.dumps({"text": " hello there "}).encode()
        w.write(json.dumps({"type": "transcript", "data_length": len(body)}).encode() + b"\n" + body); await w.drain(); w.close()

    srv = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = srv.sockets[0].getsockname()[1]

    class Local(voice.WyomingWhisper):
        async def _open(self):  # stands in for `ssh -W`: a plain TCP connection
            r, w = await asyncio.open_connection("127.0.0.1", port)
            class P:
                stdin, stdout = w, r
                def kill(self): w.close()
                async def wait(self): pass
            return P()

    assert await Local().transcribe(b"\x00\x01" * 5000, 16000) == "hello there"
    assert got["events"][:2] == ["transcribe", "audio-start"] and got["events"][-1] == "audio-stop" and len(got["audio"]) == 10000
    assert await Local().transcribe(b"", 16000) == "", "empty audio is not sent anywhere"
    srv.close()


async def test_elevenlabs_client_streams_whole_samples_and_reports_failures(tmp_path):
    f = tmp_path / "k"; f.write_text("secret-key\n")
    seen = {}

    def handler(req):
        seen["key"], seen["url"], seen["body"] = req.headers["xi-api-key"], str(req.url), json.loads(req.content)
        return httpx.Response(200, content=b"\x01\x00" * 5 + b"\x02")  # an odd trailing byte is held back

    el = voice.ElevenLabs(key_file=str(f), voice="VOICE1", model="m1")
    out = [c async for c in el.stream("hi there", transport=httpx.MockTransport(handler))]
    assert b"".join(out) == b"\x01\x00" * 5 and seen["key"] == "secret-key" and "VOICE1/stream" in seen["url"] and "pcm_24000" in seen["url"]
    assert seen["body"] == {"text": "hi there", "model_id": "m1"}
    with pytest.raises(voice.VoiceError):
        [c async for c in el.stream("x", transport=httpx.MockTransport(lambda r: httpx.Response(401)))]
    with pytest.raises(voice.VoiceError):
        [c async for c in voice.ElevenLabs(key_file=str(tmp_path / "none")).stream("x")]


async def test_an_utterance_that_never_finishes_is_dropped_and_does_not_block_new_ones(env, monkeypatch):
    import phone_gateway.gateway as g
    gw, store, audit, key, dev = env
    gw.neon, gw.stt, gw.tts = FakeNeon(), FakeSTT(), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()
    ws.feed(audio("x1", 0, b"\x00\x00" * 100)); ws.feed(audio("x2", 0, b"\x00\x00" * 100))   # two half-sent utterances fill the slots
    await asyncio.sleep(0.05)
    ws.feed(audio("x3", 0, b"\x00\x00" * 100, last=True))
    m = await asyncio.wait_for(ws.sent.get(), 3)
    assert m["type"] == "transcript" and m["error"] == "busy"
    clock = [g.time.time() + 200]; monkeypatch.setattr(g.time, "time", lambda: clock[0])   # 200 s later they are stale
    ws.feed(audio("x4", 0, b"\x00\x00" * 100, last=True))
    m = await asyncio.wait_for(ws.sent.get(), 3)
    assert m["type"] == "transcript" and m["text"] == "remind me in ten minutes"
    await ws.close(); await task
