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


async def test_a_spoken_turn_logs_where_its_time_went(env, caplog):
    import logging
    gw, store, audit, key, dev = env
    gw.neon, gw.stt, gw.tts = FakeNeon(), FakeSTT(), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw)
    await ws.sent.get()  # ready
    with caplog.at_level(logging.INFO, logger="phone_gateway"):
        ws.feed(audio("turn-abcdef", 0, b"\x00\x01" * 8000)); ws.feed(audio("turn-abcdef", 1, b"\x00\x01" * 8000, last=True))
        await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
        await asyncio.sleep(0.05)  # the line is logged just after the last frame is sent
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("voice-timing")]
    assert len(lines) == 1, lines
    line = lines[0]
    assert "turn=turn-abc" in line and "audio_s=1.0" in line, "32000 bytes of 16-bit audio at 16 kHz is one second"
    for hop in ("upload_ms=", "stt_ms=", "neon_ms=", "tts_ms=", "first_audio_ms=", "total_ms="):
        assert hop in line, f"{hop} missing from {line}"
    assert line.split("tts_each=")[1].count(",") == 1, "one first-byte time per spoken piece (two pieces here)"
    ws.feed({"v": 1, "type": "bye"}); await ws.close(); await task


async def test_a_turn_that_never_got_spoken_logs_only_the_hops_it_reached(env, caplog):
    import logging
    gw, store, audit, key, dev = env
    gw.neon, gw.stt, gw.tts = FakeNeon(), FakeSTT(), FakeTTS(fail=True)
    ws, task = await connect(gw, key, dev); await wait_connected(gw)
    await ws.sent.get()
    with caplog.at_level(logging.INFO, logger="phone_gateway"):
        ws.feed(audio("t2", 0, b"\x00\x01" * 800, last=True))
        await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
        await asyncio.sleep(0.05)
    line = next(r.getMessage() for r in caplog.records if r.getMessage().startswith("voice-timing"))
    assert "stt_ms=" in line and "neon_ms=" in line and "total_ms=" in line
    assert "first_audio_ms=" not in line and "tts_each=" not in line, "no audio ever left the gateway"
    ws.feed({"v": 1, "type": "bye"}); await ws.close(); await task


async def test_tool_narration_aside_is_spoken_without_entering_reply_text(env):
    class AsideNeon:
        async def answer(self, text):
            yield "neon", ""
            yield "aside", "Let me take a look."
            yield "neon", "The front door is locked."

    gw, store, audit, key, dev = env
    gw.neon, gw.stt, gw.tts = AsideNeon(), FakeSTT(), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw)
    await ws.sent.get()
    ws.feed(audio("t-aside", 0, b"\x00\x01" * 1600, last=True))
    msgs = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    answer_text = "".join(m.get("text", "") for m in msgs if m["type"] == "answer")
    assert "Let me take a look." not in answer_text
    assert "The front door is locked." in answer_text
    assert gw.tts.said == ["Let me take a look.", "The front door is locked."]
    ws.feed({"v": 1, "type": "bye"}); await ws.close(); await task


async def test_streaming_resampler_16k_to_24k_and_passthrough():
    import array, math
    # 1600 samples at 16 kHz (100 ms) * 3 chunks -> ~7200 samples at 24 kHz
    res = voice.StreamingResampler(16000, 24000)
    full = array.array("h", [int(16000 * math.sin(2 * math.pi * 440 * i / 16000)) for i in range(4800)]).tobytes()
    out = []
    # Split on an odd byte boundary to exercise byte carry too
    for chunk in (full[:3199], full[3199:6401], full[6401:]):
        out.extend(res.feed(chunk))
    out.extend(res.flush())
    assert 7198 <= len(out) <= 7202
    assert max(out) > 0.45 and min(out) < -0.45

    # 24 kHz passthrough
    p = voice.StreamingResampler(24000, 24000)
    pcm = array.array("h", [0, 16384, -16384]).tobytes()
    assert p.feed(pcm) == [0.0, 0.5, -0.5] and p.flush() == []


async def test_kyutai_stt_streams_msgpack_and_detects_semantic_eos():
    import msgpack
    import websockets

    seen = {"headers": None, "audio_frames": 0, "marker": False}

    async def handler(ws):
        seen["headers"] = dict(ws.request.headers)
        async for raw in ws:
            msg = msgpack.unpackb(raw, raw=False)
            if msg["type"] == "Audio":
                seen["audio_frames"] += 1
                if seen["audio_frames"] == 1:
                    await ws.send(msgpack.packb({"type": "Word", "text": "turn", "start_time": 0.1}, use_bin_type=True))
                    await ws.send(msgpack.packb({"type": "Word", "text": "on", "start_time": 0.2}, use_bin_type=True))
                elif seen["audio_frames"] == 2:
                    await ws.send(msgpack.packb({"type": "Word", "text": "lights", "start_time": 0.3}, use_bin_type=True))
                    await ws.send(msgpack.packb({"type": "Step", "prs": [0.9, 0.8, 0.72, 0.4]}, use_bin_type=True))
            elif msg["type"] == "Marker":
                seen["marker"] = True
                await ws.send(msgpack.packb({"type": "Marker", "id": msg["id"]}, use_bin_type=True))
                break

    async with websockets.serve(handler, "127.0.0.1", 0) as srv:
        port = srv.sockets[0].getsockname()[1]
        eos_hits = []
        stt = voice.KyutaiSTT(url=f"ws://127.0.0.1:{port}", api_key="test-token")
        stream = stt.open_stream(16000, on_eos=lambda: eos_hits.append(True))
        # Feed 200 ms of 16 kHz PCM (3200 samples -> 4800 @ 24 kHz -> 2 full 1920-sample frames)
        chunk = b"\x00\x01" * 1600
        stream.feed(chunk)
        stream.feed(chunk)
        # Wait briefly to prove audio streams BEFORE finish() is called
        for _ in range(50):
            if seen["audio_frames"] >= 2 and stream.eos_triggered:
                break
            await asyncio.sleep(0.02)
        assert seen["audio_frames"] >= 2, "chunks must stream live before finish()"
        assert stream.eos_triggered and eos_hits == [True]
        text = await stream.finish()
        assert text == "turn on lights"
        assert seen["marker"] is True
        assert seen["headers"].get("kyutai-api-key") == "test-token"


async def test_gateway_streams_audio_live_and_cancels_stale_or_falls_back(env, monkeypatch):
    import phone_gateway.gateway as g

    class FakeStream:
        def __init__(self, fail=False):
            self.chunks = []
            self.cancelled = False
            self.finished = False
            self.fail = fail

        def feed(self, pcm: bytes):
            self.chunks.append(len(pcm))

        async def finish(self) -> str:
            self.finished = True
            if self.fail:
                raise voice.VoiceError("kyutai down")
            return "streamed hello"

        def cancel(self):
            self.cancelled = True

    class FakeStreamingSTT:
        def __init__(self, fail=False, fallback=None):
            self.fail = fail
            self.fallback = fallback
            self.streams = []

        def open_stream(self, rate: int):
            s = FakeStream(fail=self.fail)
            self.streams.append((rate, s))
            return s

    gw, store, audit, key, dev = env
    streaming = FakeStreamingSTT()
    gw.neon, gw.stt, gw.tts = FakeNeon(), streaming, FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()

    # Live streaming turn: chunks hit feed() before last=True
    ws.feed(audio("s1", 0, b"\x00\x01" * 800))
    await asyncio.sleep(0.05)
    assert len(streaming.streams) == 1 and streaming.streams[0][1].chunks == [1600]
    assert streaming.streams[0][1].finished is False
    ws.feed(audio("s1", 1, b"\x00\x01" * 400, last=True))
    frames = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert frames[0]["type"] == "transcript" and frames[0]["text"] == "streamed hello"
    assert streaming.streams[0][1].chunks == [1600, 800] and streaming.streams[0][1].finished is True

    # Stale utterance cancels its stream cleanly
    ws.feed(audio("stale1", 0, b"\x00\x01" * 100))
    await asyncio.sleep(0.05)
    stale_stream = streaming.streams[-1][1]
    assert stale_stream.cancelled is False
    real_now = g.time.time()
    monkeypatch.setattr(g.time, "time", lambda: real_now + 200)
    ws.feed(audio("s2", 0, b"\x00\x01" * 100, last=True))
    await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert stale_stream.cancelled is True

    # Fallback when Kyutai stream fails
    fb = FakeSTT("whisper saved the day")
    gw.stt = FakeStreamingSTT(fail=True, fallback=fb)
    ws.feed(audio("fb1", 0, b"\x00\x01" * 500, last=True))
    frames = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert frames[0]["text"] == "whisper saved the day" and fb.heard == [(1000, 16000)]

    await ws.close(); await task


async def test_elevenlabs_reuses_persistent_client(tmp_path):
    f = tmp_path / "k"; f.write_text("secret-key\n")
    el = voice.ElevenLabs(key_file=str(f), voice="V1", model="eleven_v4_turbo")
    c1 = el._get_client()
    c2 = el._get_client()
    assert c1 is c2 and not c1.is_closed
    await el.aclose()
    assert c1.is_closed
    c3 = el._get_client()
    assert c3 is not c1 and not c3.is_closed
    await el.aclose()


async def test_gateway_sends_end_of_speech_while_recording_and_ignores_late_eos(env):
    class EosStream:
        def __init__(self, on_eos=None):
            self.on_eos = on_eos
            self.chunks = []

        def feed(self, pcm: bytes):
            self.chunks.append(len(pcm))

        async def finish(self) -> str:
            return "turn off the lamp"

        def cancel(self):
            pass

    class EosSTT:
        def __init__(self):
            self.streams = []

        def open_stream(self, rate: int, on_eos=None):
            s = EosStream(on_eos=on_eos)
            self.streams.append(s)
            return s

    gw, store, audit, key, dev = env
    stt = EosSTT()
    gw.neon, gw.stt, gw.tts = FakeNeon(), stt, FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()

    # While recording (before last=True), semantic EOS triggers an end_of_speech frame for this turn
    ws.feed(audio("eos1", 0, b"\x00\x01" * 800))
    await asyncio.sleep(0.05)
    assert len(stt.streams) == 1 and stt.streams[0].on_eos is not None
    stt.streams[0].on_eos()
    m = await asyncio.wait_for(ws.sent.get(), 3)
    assert m == {"v": 1, "type": "end_of_speech", "id": "eos1"}

    # Phone then closes the turn with last=True and gets transcript + answer as normal
    ws.feed(audio("eos1", 1, b"", last=True))
    frames = await drain(ws, lambda f: f["type"] == "answer" and f.get("done"))
    assert frames[0]["type"] == "transcript" and frames[0]["text"] == "turn off the lamp"

    # A late on_eos after last=True must not emit a stray end_of_speech frame
    stt.streams[0].on_eos()
    await asyncio.sleep(0.05)
    assert ws.sent.empty()

    await ws.close(); await task
