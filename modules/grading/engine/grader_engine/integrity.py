from __future__ import annotations

from pathlib import Path
from typing import Any

import httpx

from grader_engine.canaries import run_canary_check
from grader_engine.config import Settings, get_settings
from grader_engine.stylometric.analyze import STYLOMETRIC_HIGH_SCORE, analyze_text

DEFAULT_AI_DETECTOR_THRESHOLD = 0.5
DEFAULT_AI_DETECTOR_TIMEOUT_SEC = 90.0
STYLOMETRIC_MIN_CATEGORIES = 2
DESKLIB_REVIEW_MEAN = 0.85

_LIKELIHOOD_RANK = {"none": 0, "low": 1, "moderate": 2, "high": 3}


def _resolve_canary_dir(settings: Settings) -> Path:
    canary_dir = settings.canary_dir
    if canary_dir.is_absolute():
        return canary_dir
    return Path.cwd() / canary_dir


def _pattern_likelihood_band(mean_probability: float) -> str:
    if mean_probability < 0.35:
        return "none"
    if mean_probability < 0.50:
        return "low"
    if mean_probability < 0.70:
        return "moderate"
    return "high"


def _desklib_likelihood(desklib: dict[str, Any]) -> str:
    if not desklib.get("_desklib_available"):
        return ""
    band = str(desklib.get("pattern_likelihood_band") or "").strip().lower()
    mapping = {
        "none": "none",
        "low": "low",
        "moderate": "moderate",
        "high": "high",
    }
    return mapping.get(band, "low")


def _combined_likelihood(*bands: str) -> str:
    best = "none"
    for band in bands:
        b = str(band or "").strip().lower()
        if _LIKELIHOOD_RANK.get(b, -1) > _LIKELIHOOD_RANK.get(best, 0):
            best = b
    return best


def _append_review_reason(integrity_review: dict[str, Any], addition: str) -> None:
    addition = (addition or "").strip()
    if not addition:
        return
    existing = str(integrity_review.get("recommended_review_reason") or "").strip()
    integrity_review["recommended_review_reason"] = (
        f"{existing} {addition}".strip() if existing else addition
    )


def _apply_ensemble_review(
    integrity_review: dict[str, Any],
    *,
    desklib: dict[str, Any],
    canary_review: dict[str, Any],
    stylometric: dict[str, Any],
) -> None:
    """Recommend human review only — never auto-fail on a single signal."""
    reasons: list[str] = []

    if desklib.get("_desklib_available"):
        mean_p = float(desklib.get("mean_chunk_ai_probability") or 0.0)
        if mean_p >= DESKLIB_REVIEW_MEAN:
            reasons.append(
                f"Desklib mean segment AI probability {mean_p:.0%} "
                "(stylistic screen — verify with process check)."
            )

    if isinstance(canary_review, dict) and canary_review.get("_canary_available"):
        hits = canary_review.get("hits") or []
        if hits or canary_review.get("soft_flag"):
            add = (
                canary_review.get("soft_flag_reason")
                or canary_review.get("summary")
                or "Planted canary matched."
            )
            reasons.append(str(add).strip())

    if stylometric.get("_stylometric_available"):
        score = int(stylometric.get("score") or 0)
        cats = int(stylometric.get("distinct_category_count") or 0)
        if score >= STYLOMETRIC_HIGH_SCORE and cats >= STYLOMETRIC_MIN_CATEGORIES:
            cat_list = ", ".join(stylometric.get("pattern_categories") or [])
            reasons.append(
                f"Heuristic stylometric score {score}/100 across {cats} pattern categories "
                f"({cat_list}) — phrase/heuristic screen, not proof of AI use."
            )

    if reasons:
        integrity_review["recommend_human_review"] = True
        _append_review_reason(integrity_review, "; ".join(reasons))


def call_ai_detector(
    *,
    paper: str,
    settings: Settings | None = None,
    threshold: float = DEFAULT_AI_DETECTOR_THRESHOLD,
    timeout_sec: float = DEFAULT_AI_DETECTOR_TIMEOUT_SEC,
) -> dict[str, Any]:
    """Score full paper via ai-text-detector sidecar. Returns advisory pattern scores only."""
    cfg = settings or get_settings()
    base = (cfg.ai_detector_url or "").rstrip("/")
    if not base:
        return {"error": "ai_detector_url empty", "_desklib_available": False}

    payload = {
        "text": (paper or "")[:200000],
        "threshold": float(threshold),
        "chunk": True,
    }
    try:
        with httpx.Client(timeout=timeout_sec) as client:
            response = client.post(
                f"{base}/detect",
                json=payload,
                headers={"Accept": "application/json"},
            )
            response.raise_for_status()
            data = response.json()
    except Exception as exc:
        return {"error": str(exc), "_desklib_available": False}

    if not isinstance(data, dict):
        return {"error": "non-object response", "_desklib_available": False}

    mean_p = float(data.get("mean_chunk_ai_probability", data.get("ai_probability") or 0.0))
    max_p = float(data.get("max_chunk_ai_probability", mean_p))
    label = data.get("label") or ("ai" if mean_p >= threshold else "human")
    band = _pattern_likelihood_band(mean_p)

    return {
        "_desklib_available": True,
        "model": data.get("model"),
        "device": data.get("device"),
        "ai_probability": round(float(data.get("ai_probability", mean_p)), 4),
        "mean_chunk_ai_probability": round(mean_p, 4),
        "max_chunk_ai_probability": round(max_p, 4),
        "label": label,
        "threshold": float(threshold),
        "chunk_count": int(data.get("chunk_count") or 1),
        "pattern_likelihood_band": band,
        "chunks": data.get("chunks"),
        "screened_text": data.get("screened_text"),
        "screened": data.get("screened"),
        "stripped_heading_lines": data.get("stripped_heading_lines"),
        "note": (
            "Desklib stylistic classifier only — not proof of AI use; "
            "false positives occur on polished student / L2 writing."
        ),
    }


def run_integrity(
    *,
    paper: str,
    assignment: str,
    canvas_id: int | None,
    settings: Settings | None = None,
) -> dict[str, Any]:
    """Desklib + canaries + stylometric heuristics; ensemble recommends review only."""
    cfg = settings or get_settings()
    integrity_review: dict[str, Any] = {}

    try:
        canary_review = run_canary_check(
            paper=paper,
            assignment=assignment,
            canvas_id=canvas_id,
            canary_dir=_resolve_canary_dir(cfg),
        )
    except Exception as exc:
        canary_review = {"error": str(exc), "_canary_available": False}

    try:
        desklib_result = call_ai_detector(paper=paper, settings=cfg)
    except Exception as exc:
        desklib_result = {"error": str(exc), "_desklib_available": False}

    try:
        stylometric_result = analyze_text(paper)
    except Exception as exc:
        stylometric_result = {"error": str(exc), "_stylometric_available": False}

    if isinstance(desklib_result, dict):
        integrity_review["desklib"] = desklib_result
    if isinstance(canary_review, dict):
        integrity_review["canary_review"] = canary_review
    if isinstance(stylometric_result, dict):
        integrity_review["stylometric"] = stylometric_result
        if stylometric_result.get("_stylometric_available"):
            for pat in stylometric_result.get("patterns") or []:
                if not isinstance(pat, dict):
                    continue
                integrity_review.setdefault("ai_patterns_noticed", []).append(
                    {
                        "pattern": pat.get("category") or "Heuristic pattern",
                        "description": pat.get("phrase") or "",
                        "severity": "moderate" if (pat.get("score") or 0) >= 10 else "low",
                    }
                )

    desklib = desklib_result if isinstance(desklib_result, dict) else {}
    canary = canary_review if isinstance(canary_review, dict) else {}
    stylometric = stylometric_result if isinstance(stylometric_result, dict) else {}
    _apply_ensemble_review(
        integrity_review,
        desklib=desklib,
        canary_review=canary,
        stylometric=stylometric,
    )

    likelihood = _combined_likelihood(
        _desklib_likelihood(desklib),
        str(stylometric.get("likelihood_band") or ""),
    )
    if likelihood and (
        desklib.get("_desklib_available")
        or stylometric.get("_stylometric_available")
        or canary.get("_canary_available")
    ):
        integrity_review["ai_assistance_likelihood"] = likelihood
        integrity_review["_integrity_available"] = True
        integrity_review.setdefault(
            "limitations_of_screening",
            "Screens are advisory; instructor judgment and process checks remain primary.",
        )

    return integrity_review
