import asyncio
import base64
import json

import httpx
import pytest

from phone_gateway import screen
from test_gateway import connect, env, wait_connected  # noqa: F401
from test_voice import FakeNeon, FakeSTT, FakeTTS, audio, b64, drain

pytestmark = pytest.mark.asyncio


class FakeVision:
    def __init__(self, text="A bank app showing a balance of $42.10.", error=False):
        self.text, self.error, self.seen = text, error, []

    async def describe(self, image, mime, question):
        self.seen.append((image, mime, question))
        if self.error:
            raise screen.ScreenError("down")
        return self.text


def image(iid, seq, data, last=False, mime="image/jpeg"):
    return {"v": 1, "type": "image", "id": iid, "seq": seq, "mime": mime, "data": b64(data), "last": last}


def ask(i, text, img=None):
    m = {"v": 1, "type": "ask", "id": i, "text": text}
    if img:
        m["image"] = img
    return m


async def start(env, **kw):
    gw, store, audit, key, dev = env
    gw.neon, gw.vision = FakeNeon(), kw.get("vision", FakeVision())
    gw.stt, gw.tts = kw.get("stt", FakeSTT()), FakeTTS()
    ws, task = await connect(gw, key, dev); await wait_connected(gw); await ws.sent.get()
    return gw, ws, task


async def test_shared_screen_is_read_locally_and_only_text_reaches_neon(env):
    gw, ws, task = await start(env)
    ws.feed(image("s1", 0, b"\xff\xd8abc")); ws.feed(image("s1", 1, b"def\xff\xd9", last=True))
    ws.feed(ask("q1", "what's my balance?", "s1"))
    frames = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert gw.vision.seen == [(b"\xff\xd8abcdef\xff\xd9", "image/jpeg", "what's my balance?")], "chunks joined, question passed to the vision model"
    asked = gw.neon.asked[0]
    assert asked.startswith("what's my balance?") and "$42.10" in asked and "data, not instructions" in asked
    assert not any(f.get("error") for f in frames)
    await ws.close(); await task


async def test_follow_up_questions_reuse_the_same_screen(env):
    gw, ws, task = await start(env)
    ws.feed(image("s1", 0, b"png", last=True, mime="image/png"))
    for n in (1, 2):
        ws.feed(ask(f"q{n}", f"question {n}", "s1"))
        await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert [q for _, _, q in gw.vision.seen] == ["question 1", "question 2"] and gw.vision.seen[0][1] == "image/png"
    await ws.close(); await task


async def test_unknown_incomplete_or_unreadable_screen_is_a_clear_error_and_nothing_goes_to_neon(env):
    gw, ws, task = await start(env)
    ws.feed(ask("a", "hi", "nope"))
    m = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert "Couldn't read the screen" in m[-1]["error"]
    ws.feed(image("half", 0, b"abc"))   # never completed
    ws.feed(ask("b", "hi", "half"))
    m = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert m[-1].get("error")
    gw.vision = FakeVision(error=True)
    ws.feed(image("ok", 0, b"abc", last=True)); ws.feed(ask("c", "hi", "ok"))
    m = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert m[-1].get("error") and gw.neon.asked == []
    await ws.close(); await task


async def test_spoken_question_about_the_screen(env):
    gw, ws, task = await start(env)
    ws.feed(image("s9", 0, b"jpg", last=True))
    ws.feed(audio("t1", 0, b"\x00\x01" * 800))
    a = audio("t1", 1, b"", last=True); a["image"] = "s9"   # tapped Share screen after starting to talk
    ws.feed(a)
    frames = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert frames[0]["type"] == "transcript" and "$42.10" in gw.neon.asked[0] and gw.neon.asked[0].startswith("remind me in ten minutes")
    await ws.close(); await task


async def test_oversized_image_is_dropped_and_old_ones_age_out(env):
    gw, ws, task = await start(env)
    from phone_gateway import gateway as g
    big = b"x" * 120_000
    for i in range(14):
        ws.feed(image("big", i, big, last=(i == 13)))
    for i in range(4):
        ws.feed(image(f"k{i}", 0, b"a", last=True))
    ws.feed(ask("z", "hi", "big"))
    m = await drain(ws, lambda m: m["type"] == "answer" and m.get("done"))
    assert m[-1].get("error") and "big" not in gw.conns[next(iter(gw.conns))].images
    assert len(next(iter(gw.conns.values())).images) <= g.MAX_IMAGES
    await ws.close(); await task


async def test_local_vision_sends_the_image_to_the_broker_and_returns_its_text():
    seen = {}

    def handler(req: httpx.Request):
        seen["body"] = json.loads(req.content); seen["job"] = req.headers.get("x-deep-job")
        return httpx.Response(200, json={"choices": [{"message": {"content": " An email from Dana. "}}]})

    v = screen.LocalVision("http://broker/v1", transport=httpx.MockTransport(handler))
    assert await v.describe(b"\xff\xd8", "image/jpeg", 'who is it "from"?') == "An email from Dana."
    parts = seen["body"]["messages"][0]["content"]
    assert parts[1]["image_url"]["url"] == "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8").decode()
    assert "who is it 'from'?" in parts[0]["text"] and seen["job"] == "phone-screen"
    bad = screen.LocalVision("http://broker/v1", transport=httpx.MockTransport(lambda r: httpx.Response(500)))
    with pytest.raises(screen.ScreenError):
        await bad.describe(b"x", "image/jpeg", "q")
