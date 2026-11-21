import asyncio
import json

import httpx
import pytest

from phone_gateway import assist


def client(tmp_path, handler):
    f = tmp_path / "tok"
    f.write_text("tok-1\n")
    return assist.NeonClient(url="http://shell.test", token_file=str(f)), httpx.MockTransport(handler)


def collect(c, transport, text="remind me"):
    async def go():
        return [x async for x in c.answer(text, transport=transport)]
    return asyncio.run(go())


def test_streams_text_lines_and_joins_messages(tmp_path):
    seen = {}

    def handler(req):
        seen["auth"], seen["body"] = req.headers["authorization"], json.loads(req.content)
        body = "\n".join(json.dumps(x) for x in [{"type": "tool", "name": "remind_me"}, {"type": "text", "text": "Done."}, {"type": "text", "text": "Set for 3:24."}, {"type": "done"}]) + "\n"
        return httpx.Response(200, content=body)

    c, t = client(tmp_path, handler)
    out = collect(c, t)
    assert out[0] == ("neon", "") and [p for _, p in out[1:]] == ["Done.", " Set for 3:24."]
    assert seen["auth"] == "Bearer tok-1" and seen["body"] == {"text": "remind me"}


def test_refusal_or_unreachable_before_any_text_is_neon_unavailable(tmp_path):
    c, t = client(tmp_path, lambda req: httpx.Response(409, json={"error": "busy"}))
    with pytest.raises(assist.NeonUnavailable):
        collect(c, t)

    def boom(req):
        raise httpx.ConnectError("down")

    c, t = client(tmp_path, boom)
    with pytest.raises(assist.NeonUnavailable):
        collect(c, t)
    c2 = assist.NeonClient(url="http://shell.test", token_file=str(tmp_path / "missing"))
    with pytest.raises(assist.NeonUnavailable):
        collect(c2, t)


def test_error_line_after_text_is_a_real_error_not_a_fallback(tmp_path):
    body = json.dumps({"type": "text", "text": "Working"}) + "\n" + json.dumps({"type": "error", "message": "Neon took too long"}) + "\n"
    c, t = client(tmp_path, lambda req: httpx.Response(200, content=body))
    with pytest.raises(RuntimeError):
        collect(c, t)
