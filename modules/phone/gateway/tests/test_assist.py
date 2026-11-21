import asyncio
import json

from phone_gateway import assist
from phone_gateway.protocol import Ask, parse_device_message


class FakeLLM:
    def __init__(self, route_out, pieces=("Hel", "lo")):
        self.route_out, self.pieces, self.calls = route_out, pieces, []

    async def complete(self, model, system, user, max_tokens):
        self.calls.append(("complete", model))
        if isinstance(self.route_out, Exception):
            raise self.route_out
        return self.route_out

    async def stream(self, model, system, user, max_tokens):
        self.calls.append(("stream", model))
        for p in self.pieces:
            yield p


def run(llm, text="hi"):
    async def go():
        return [x async for x in assist.answer(llm, text)]
    return asyncio.run(go())


def test_chat_uses_small_model():
    llm = FakeLLM('{"route":"chat"}')
    out = run(llm)
    assert out[0] == ("chat", "") and "".join(c for _, c in out) == "Hello"
    assert llm.calls[-1] == ("stream", "voice")


def test_hard_uses_big_model():
    llm = FakeLLM('noise {"route": "hard"} noise')
    run(llm)
    assert llm.calls[-1] == ("stream", "deep")


def test_unwired_route_is_labelled_and_uses_big_model():
    llm = FakeLLM('{"route":"home"}')
    out = run(llm, "turn off the lights")
    assert out[0][0] == "home*" and llm.calls[-1] == ("stream", "deep")


def test_bad_classifier_output_or_failure_falls_back_to_hard():
    for bad in ("not json", '{"route":"rm -rf"}', RuntimeError("down")):
        llm = FakeLLM(bad)
        assert run(llm)[0][0] == "hard"


def test_ask_message_parsing_limits():
    m = parse_device_message(json.dumps({"v": 1, "type": "ask", "id": "a1", "text": "what time is it"}))
    assert isinstance(m, Ask)
    for bad in ({"text": ""}, {"text": "x" * 4001}):
        try:
            parse_device_message(json.dumps({"v": 1, "type": "ask", "id": "a1", **bad}))
            assert False
        except Exception as e:  # noqa: BLE001
            assert "ask" in str(e)
