import asyncio
import json
from unittest.mock import AsyncMock, patch

import pytest
from fastapi.testclient import TestClient

from grader_engine.config import Settings
from grader_engine.engine import grade_submission
from grader_engine.models import GradeRequest

FIXTURE_APA = {
    "apa_present": True,
    "summary": "Citations follow APA 7.",
    "issues": [],
    "examples": [],
}

FIXTURE_GRAMMAR = {
    "severity_overall": "low",
    "issues": [{"example": "a minor typo", "category": "spelling", "fix": "fix typo"}],
}

FIXTURE_COHERENCE = {
    "coherence": "The section flows logically.",
    "off_topic_or_misfit": [],
    "revision_tasks": [],
}

FIXTURE_FINAL = {
    "fulfillment": "mostly",
    "rationale": "You address the assignment prompt well.",
    "missing_or_weak_elements": [],
    "top_priority_revisions": ["Expand the conclusion."],
}

FIXTURE_RUBRIC = {
    "total_points_awarded": 8.5,
    "max_points": 10.0,
    "rubric_scores": [
        {
            "criterion": "Content",
            "points_awarded": 4.0,
            "max_for_criterion": 5.0,
            "comment": "You clearly identify key themes.",
            "evidence_quote": "marriage is foundational",
        },
        {
            "criterion": "Writing",
            "points_awarded": 4.5,
            "max_for_criterion": 5.0,
            "comment": "Your prose is clear with minor polish needed.",
            "evidence_quote": "",
        },
    ],
    "comments_to_student": "Strong work overall; tighten your conclusion.",
}


def _settings(**overrides) -> Settings:
    defaults = {
        "llm_base_url": "http://llm.test/v1",
        "llm_model": "test-model",
        "ai_detector_url": "",
        "canary_dir": "canaries",
    }
    defaults.update(overrides)
    return Settings(**defaults)


async def _mock_chat_json(*, messages, settings=None, model=None):
    user = messages[-1]["content"]
    if "Evaluate APA-style citation" in user:
        return FIXTURE_APA
    if "List MAJOR grammar" in user:
        return FIXTURE_GRAMMAR
    if "Evaluate internal coherence" in user:
        return FIXTURE_COHERENCE
    if "fulfillment: none|partial|mostly|full" in user:
        return FIXTURE_FINAL
    if "Return STRICT JSON ONLY:" in user and "rubric_scores" in user:
        return FIXTURE_RUBRIC
    return {}


@pytest.fixture
def grade_request() -> GradeRequest:
    return GradeRequest(
        assignment="Reflect on why marriage and family matter.",
        rubric="Content (5 pts), Writing (5 pts)",
        max_points=10.0,
        filename="essay.txt",
        paper_text=(
            "Marriage and family are foundational to society. "
            "Research shows stable families benefit child development."
        ),
        canvas_id=None,
    )


@patch("grader_engine.sections.chat_json", new_callable=AsyncMock)
@patch("grader_engine.rubric.chat_json", new_callable=AsyncMock)
def test_grade_submission_response_shape(mock_rubric_chat, mock_sections_chat, grade_request):
    mock_sections_chat.side_effect = _mock_chat_json
    mock_rubric_chat.side_effect = _mock_chat_json

    result = asyncio.run(grade_submission(grade_request, _settings()))

    assert result["pipeline"] == "grader-engine"
    assert isinstance(result["integrity_review"], dict)
    assert isinstance(result["sections"], list)
    assert len(result["sections"]) >= 1
    assert result["sections"][0]["passes"]["apa"] == FIXTURE_APA
    assert result["final_evaluation"]["fulfillment"] == "mostly"

    scoring = result["rubric_scoring"]
    assert scoring["total_points_awarded"] == 8.5
    assert scoring["max_points"] == 10.0
    assert isinstance(scoring["comments_to_student"], str)
    assert len(scoring["rubric_scores"]) == 2
    row = scoring["rubric_scores"][0]
    assert "criterion" in row
    assert "points_awarded" in row
    assert "max_for_criterion" in row
    assert "comment" in row
    assert "evidence_quote" in row


@patch("grader_engine.engine.run_integrity")
@patch("grader_engine.sections.chat_json", new_callable=AsyncMock)
@patch("grader_engine.rubric.chat_json", new_callable=AsyncMock)
def test_grade_route_returns_200(
    mock_rubric_chat,
    mock_sections_chat,
    mock_integrity,
    grade_request,
):
    mock_sections_chat.side_effect = _mock_chat_json
    mock_rubric_chat.side_effect = _mock_chat_json
    mock_integrity.return_value = {"_integrity_available": True, "ai_assistance_likelihood": "none"}

    from grader_engine.main import create_app

    client = TestClient(create_app())
    response = client.post("/v1/grade", json=grade_request.model_dump())

    assert response.status_code == 200
    body = response.json()
    assert body["pipeline"] == "grader-engine"
    assert body["rubric_scoring"]["total_points_awarded"] == 8.5
    assert body["final_evaluation"]["fulfillment"] == "mostly"


@patch("grader_engine.rubric.chat_json", new_callable=AsyncMock)
@patch("grader_engine.sections.chat_json", new_callable=AsyncMock)
def test_heuristic_fallback_when_scoring_llm_fails(
    mock_sections_chat, mock_rubric_chat, grade_request
):
    mock_sections_chat.side_effect = _mock_chat_json
    mock_rubric_chat.side_effect = Exception("LLM timeout")

    result = asyncio.run(grade_submission(grade_request, _settings()))
    scoring = result["rubric_scoring"]

    assert scoring["_grade_source"] == "heuristic_local"
    assert scoring["total_points_awarded"] is not None
    assert scoring["max_points"] == 10.0
    assert len(scoring["rubric_scores"]) >= 1
    assert all("criterion" in r for r in scoring["rubric_scores"])
