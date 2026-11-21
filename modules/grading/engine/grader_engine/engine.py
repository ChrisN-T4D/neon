"""Core grading orchestration: extract → sections → integrity → final → rubric."""

from __future__ import annotations

from typing import Any

from grader_engine.config import Settings, get_settings
from grader_engine.extract import extract_text
from grader_engine.integrity import run_integrity
from grader_engine.models import GradeRequest
from grader_engine.rubric import score_rubric
from grader_engine.sections import run_final_evaluation, run_section_passes


def _compact_integrity_for_scorer(integrity: dict[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {
        "_integrity_available": True,
        "ai_assistance_likelihood": integrity.get("ai_assistance_likelihood"),
        "recommend_human_review": integrity.get("recommend_human_review"),
        "recommended_review_reason": (integrity.get("recommended_review_reason") or "")[:800],
    }
    desk = integrity.get("desklib")
    if isinstance(desk, dict) and desk.get("_desklib_available"):
        out["desklib"] = {
            "ai_probability": desk.get("ai_probability"),
            "pattern_likelihood_band": desk.get("pattern_likelihood_band"),
        }
    canary = integrity.get("canary_review")
    if isinstance(canary, dict):
        out["canary_review"] = {
            "soft_flag": canary.get("soft_flag"),
            "summary": canary.get("summary"),
        }
    stylometric = integrity.get("stylometric")
    if isinstance(stylometric, dict) and stylometric.get("_stylometric_available"):
        out["stylometric"] = {
            "score": stylometric.get("score"),
            "likelihood_band": stylometric.get("likelihood_band"),
            "distinct_category_count": stylometric.get("distinct_category_count"),
        }
    return out


async def grade_submission(req: GradeRequest, settings: Settings | None = None) -> dict[str, Any]:
    """Run the full grading pipeline and return a batch-grader-compatible payload."""
    cfg = settings or get_settings()

    paper = extract_text(
        paper_text=req.paper_text,
        paper_base64=req.paper_base64,
        filename=req.filename,
    )

    section_results = await run_section_passes(
        paper=paper,
        assignment=req.assignment,
        rubric=req.rubric,
        settings=cfg,
    )

    integrity_review = run_integrity(
        paper=paper,
        assignment=req.assignment,
        canvas_id=req.canvas_id,
        settings=cfg,
    )

    integrity_for_scorer: dict[str, Any] | None = None
    if integrity_review.get("_integrity_available") or integrity_review.get("desklib"):
        integrity_for_scorer = _compact_integrity_for_scorer(integrity_review)

    final_evaluation = await run_final_evaluation(
        assignment=req.assignment,
        rubric=req.rubric,
        section_results=section_results,
        settings=cfg,
    )

    rubric_scoring = await score_rubric(
        section_results=section_results,
        assignment=req.assignment,
        rubric=req.rubric,
        max_pts=req.max_points,
        paper=paper,
        integrity=integrity_for_scorer,
        settings=cfg,
    )

    sections = [item["section"] for item in section_results]

    return {
        "pipeline": "grader-engine",
        "max_points": req.max_points,
        "extracted_word_count": len(paper.split()),
        "integrity_review": integrity_review,
        "sections": sections,
        "final_evaluation": final_evaluation,
        "rubric_scoring": rubric_scoring,
    }
