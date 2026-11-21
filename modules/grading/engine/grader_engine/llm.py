from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx

from grader_engine.config import Settings, get_settings

def _extract_content(data: dict[str, Any]) -> tuple[str, str]:
    choices = data.get("choices") or []
    if not choices:
        return "", ""
    message = choices[0].get("message") or {}
    content = str(message.get("content") or "").strip()
    reasoning = str(
        message.get("reasoning_content")
        or message.get("reasoning")
        or ""
    ).strip()
    if content:
        return content, reasoning
    return reasoning, reasoning


def _parse_content(content: str) -> dict | str:
    text = content.strip()
    if not text:
        return ""
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    return content


async def chat_json(
    *,
    messages: list[dict],
    model: str | None = None,
    settings: Settings | None = None,
) -> dict | str:
    cfg = settings or get_settings()
    resolved_model = model or cfg.llm_model
    base = cfg.llm_base_url.rstrip("/")
    url = f"{base}/chat/completions"

    payload: dict[str, Any] = {
        "model": resolved_model,
        "messages": messages,
        "stream": False,
        "response_format": {"type": "json_object"},
        # Reproducible grading: same input -> same output (extra body may override).
        "temperature": 0,
        "seed": 1234,
    }
    if cfg.llm_extra_body_json.strip():
        try:
            extra = json.loads(cfg.llm_extra_body_json)
            if isinstance(extra, dict):
                payload.update(extra)
        except json.JSONDecodeError:
            pass

    timeout_sec = cfg.llm_timeout_sec
    async with httpx.AsyncClient(timeout=timeout_sec) as client:
        response = await client.post(url, json=payload, headers={"X-Deep-Job": "grader-engine scoring"})
        if response.status_code == 400 and "response_format" in payload:
            payload = {k: v for k, v in payload.items() if k != "response_format"}
            response = await client.post(url, json=payload, headers={"X-Deep-Job": "grader-engine scoring"})
        response.raise_for_status()

    content, reasoning = _extract_content(response.json())
    parsed = _parse_content(content)
    if isinstance(parsed, dict) and reasoning:
        parsed["_reasoning_trace"] = reasoning
    return parsed


def chat_json_sync(
    *,
    messages: list[dict],
    model: str | None = None,
    settings: Settings | None = None,
) -> dict | str:
    return asyncio.run(chat_json(messages=messages, model=model, settings=settings))
