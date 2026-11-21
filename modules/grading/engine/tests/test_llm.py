import asyncio
import json
from unittest.mock import AsyncMock, MagicMock, patch

import httpx
import pytest

from grader_engine.config import Settings
from grader_engine.llm import chat_json, chat_json_sync


def _mock_response(*, status_code: int = 200, content: str = "") -> MagicMock:
    response = MagicMock(spec=httpx.Response)
    response.status_code = status_code
    response.raise_for_status = MagicMock()
    if status_code >= 400:
        response.raise_for_status.side_effect = httpx.HTTPStatusError(
            "error",
            request=MagicMock(),
            response=response,
        )
    response.json.return_value = {
        "choices": [{"message": {"content": content}}],
    }
    return response


def _settings(**overrides) -> Settings:
    defaults = {
        "llm_base_url": "http://llm.test/v1",
        "llm_model": "test-model",
    }
    defaults.update(overrides)
    return Settings(**defaults)


@pytest.fixture
def mock_client():
    client = AsyncMock()
    client.__aenter__.return_value = client
    client.__aexit__.return_value = None
    with patch("grader_engine.llm.httpx.AsyncClient", return_value=client) as factory:
        yield client, factory


def test_chat_json_parses_json_object(mock_client):
    client, _ = mock_client
    client.post.return_value = _mock_response(content='{"score": 85, "pass": true}')

    result = asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Grade this."}],
            settings=_settings(),
        )
    )

    assert result == {"score": 85, "pass": True}


def test_chat_json_returns_str_when_content_not_json(mock_client):
    client, _ = mock_client
    client.post.return_value = _mock_response(content="plain text response")

    result = asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Hello"}],
            settings=_settings(),
        )
    )

    assert result == "plain text response"


def test_chat_json_uses_default_model_from_settings(mock_client):
    client, _ = mock_client
    client.post.return_value = _mock_response(content="{}")

    asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Hi"}],
            settings=_settings(llm_model="default-from-settings"),
        )
    )

    payload = client.post.call_args.kwargs["json"]
    assert payload["model"] == "default-from-settings"


def test_chat_json_uses_explicit_model(mock_client):
    client, _ = mock_client
    client.post.return_value = _mock_response(content="{}")

    asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Hi"}],
            model="override-model",
            settings=_settings(),
        )
    )

    payload = client.post.call_args.kwargs["json"]
    assert payload["model"] == "override-model"


def test_chat_json_uses_settings_timeout(mock_client):
    client, factory = mock_client
    client.post.return_value = _mock_response(content="{}")

    asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Hi"}],
            settings=_settings(llm_timeout_sec=450.0),
        )
    )

    assert factory.call_args.kwargs["timeout"] == 450.0


def test_chat_json_falls_back_to_reasoning_content(mock_client):
    client, _ = mock_client
    response = MagicMock(spec=httpx.Response)
    response.status_code = 200
    response.raise_for_status = MagicMock()
    response.json.return_value = {
        "choices": [
            {
                "message": {
                    "content": "",
                    "reasoning": '{"score": 9}',
                }
            }
        ],
    }
    client.post.return_value = response

    result = asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Hi"}],
            settings=_settings(),
        )
    )

    assert result == {"score": 9}


def test_chat_json_posts_to_settings_base_url(mock_client):
    client, _ = mock_client
    client.post.return_value = _mock_response(content="{}")

    asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Hi"}],
            settings=_settings(llm_base_url="http://192.168.1.10:11434/v1/"),
        )
    )

    assert client.post.call_args.args[0] == "http://192.168.1.10:11434/v1/chat/completions"


def test_chat_json_includes_response_format(mock_client):
    client, _ = mock_client
    client.post.return_value = _mock_response(content="{}")

    asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Hi"}],
            settings=_settings(),
        )
    )

    payload = client.post.call_args.kwargs["json"]
    assert payload["response_format"] == {"type": "json_object"}
    assert payload["messages"] == [{"role": "user", "content": "Hi"}]
    assert payload["stream"] is False


def test_chat_json_retries_without_response_format_on_400(mock_client):
    client, _ = mock_client
    bad = _mock_response(status_code=400)
    good = _mock_response(content='{"ok": true}')
    client.post.side_effect = [bad, good]

    result = asyncio.run(
        chat_json(
            messages=[{"role": "user", "content": "Hi"}],
            settings=_settings(),
        )
    )

    assert result == {"ok": True}
    assert client.post.call_count == 2
    first_payload = client.post.call_args_list[0].kwargs["json"]
    second_payload = client.post.call_args_list[1].kwargs["json"]
    assert "response_format" in first_payload
    assert "response_format" not in second_payload


def test_chat_json_sync_wrapper(mock_client):
    client, _ = mock_client
    client.post.return_value = _mock_response(content=json.dumps({"sync": True}))

    result = chat_json_sync(
        messages=[{"role": "user", "content": "Hi"}],
        settings=_settings(),
    )

    assert result == {"sync": True}
