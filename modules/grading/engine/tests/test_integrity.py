from pathlib import Path
from unittest.mock import MagicMock, patch

import httpx
import pytest

from grader_engine.config import Settings
from grader_engine.integrity import call_ai_detector, run_integrity

CANARY_DIR = Path(__file__).resolve().parent / "fixtures" / "canaries"  # an invented example course; no real canaries ship


def _settings(**overrides) -> Settings:
    defaults = {
        "ai_detector_url": "http://detector.test",
        "canary_dir": CANARY_DIR,
    }
    defaults.update(overrides)
    return Settings(**defaults)


def _mock_detector_response(*, mean_p: float, label: str = "human") -> MagicMock:
    response = MagicMock(spec=httpx.Response)
    response.raise_for_status = MagicMock()
    response.json.return_value = {
        "model": "desklib-test",
        "ai_probability": mean_p,
        "mean_chunk_ai_probability": mean_p,
        "max_chunk_ai_probability": mean_p,
        "label": label,
        "chunk_count": 2,
    }
    return response


@patch("grader_engine.integrity.httpx.Client")
def test_call_ai_detector_posts_to_settings_url(mock_client_cls):
    client = MagicMock()
    client.__enter__.return_value = client
    client.__exit__.return_value = None
    client.post.return_value = _mock_detector_response(mean_p=0.22, label="human")
    mock_client_cls.return_value = client

    result = call_ai_detector(
        paper="Student essay text.",
        settings=_settings(ai_detector_url="http://192.168.1.20:8095"),
    )

    assert result["_desklib_available"] is True
    assert result["mean_chunk_ai_probability"] == 0.22
    assert result["pattern_likelihood_band"] == "none"
    assert client.post.call_args.args[0] == "http://192.168.1.20:8095/detect"
    payload = client.post.call_args.kwargs["json"]
    assert payload["text"] == "Student essay text."
    assert payload["chunk"] is True


@patch("grader_engine.integrity.httpx.Client")
def test_call_ai_detector_returns_error_on_failure(mock_client_cls):
    client = MagicMock()
    client.__enter__.return_value = client
    client.__exit__.return_value = None
    client.post.side_effect = httpx.ConnectError("connection refused")
    mock_client_cls.return_value = client

    result = call_ai_detector(paper="text", settings=_settings())

    assert result["_desklib_available"] is False
    assert "connection refused" in result["error"]


@patch("grader_engine.integrity.call_ai_detector")
def test_run_integrity_returns_expected_keys(mock_call_detector):
    mock_call_detector.return_value = {
        "_desklib_available": True,
        "mean_chunk_ai_probability": 0.2,
        "pattern_likelihood_band": "none",
        "label": "human",
    }

    result = run_integrity(
        paper="A thoughtful reflection on marriage and family.",
        assignment="Why Marriage & Family Matters Reflection",
        canvas_id=46084,
        settings=_settings(),
    )

    assert "desklib" in result
    assert "canary_review" in result
    assert result.get("recommend_human_review") is not True
    assert result["ai_assistance_likelihood"] == "none"
    assert result["canary_review"]["_canary_available"] is True


@patch("grader_engine.integrity.call_ai_detector")
def test_run_integrity_recommends_review_for_high_desklib(mock_call_detector):
    mock_call_detector.return_value = {
        "_desklib_available": True,
        "mean_chunk_ai_probability": 0.91,
        "pattern_likelihood_band": "high",
        "label": "ai",
    }

    result = run_integrity(
        paper="Generic polished prose.",
        assignment="Unrelated assignment",
        canvas_id=None,
        settings=_settings(),
    )

    assert result["recommend_human_review"] is True
    assert "Desklib" in result["recommended_review_reason"]
    assert result["ai_assistance_likelihood"] == "high"


@patch("grader_engine.integrity.call_ai_detector")
def test_run_integrity_recommends_review_for_stylometric_ensemble(mock_call_detector):
    mock_call_detector.return_value = {
        "_desklib_available": True,
        "mean_chunk_ai_probability": 0.2,
        "pattern_likelihood_band": "none",
        "label": "human",
    }
    ai_sounding = (
        "Additionally, this crucial landscape showcases the intricate tapestry of marriage. "
        "Many experts argue that studies show a pivotal role. Despite challenges, the enduring "
        "partnership serves as a testament to profound collaboration and vibrant interplay."
    )
    result = run_integrity(
        paper=ai_sounding,
        assignment="",
        canvas_id=None,
        settings=_settings(),
    )
    assert result["stylometric"]["_stylometric_available"] is True
    assert result["stylometric"]["score"] >= 55
    assert result["stylometric"]["distinct_category_count"] >= 2
    assert result["recommend_human_review"] is True
    assert "Heuristic stylometric" in result["recommended_review_reason"]


@patch("grader_engine.integrity.call_ai_detector")
def test_run_integrity_recommends_review_for_canary_hit(mock_call_detector):
    mock_call_detector.return_value = {
        "_desklib_available": True,
        "mean_chunk_ai_probability": 0.2,
        "pattern_likelihood_band": "none",
        "label": "human",
    }

    result = run_integrity(
        paper="The essay cites Hendricks & Cho (2018) and meaning-anchor fidelity.",
        assignment="",
        canvas_id=46084,
        settings=_settings(),
    )

    assert result["canary_review"]["soft_flag"] is True
    assert result["recommend_human_review"] is True
    assert "Planted canary" in result["recommended_review_reason"]
