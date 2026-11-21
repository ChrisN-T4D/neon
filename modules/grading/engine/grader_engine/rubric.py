"""Rubric scoring via LLM with deterministic heuristic fallback."""

from __future__ import annotations

import json
import logging
import re
from typing import Any, Awaitable, Callable

logger = logging.getLogger(__name__)

from grader_engine.config import Settings, get_settings
from grader_engine.llm import chat_json

ChatFn = Callable[..., Awaitable[dict | str]]

HEURISTIC_BASELINE_PCT = 1.0
GRADING_STRICTNESS = "lenient"


def compact_section_evidence(item: dict[str, Any], detail: str = "compact") -> dict[str, Any]:
    """Build a small per-section summary for the scoring call."""
    s = item.get("section", {}) or {}
    passes = s.get("passes") or {}
    apa = passes.get("apa") if isinstance(passes.get("apa"), dict) else {}
    grammar = passes.get("grammar") if isinstance(passes.get("grammar"), dict) else {}
    coh = passes.get("coherence") if isinstance(passes.get("coherence"), dict) else {}

    apa_issues = [str(x)[:160] for x in (apa.get("issues") or []) if x]
    gram_issues_full = grammar.get("issues") or []
    coh_misfit = coh.get("off_topic_or_misfit") or []

    base: dict[str, Any] = {
        "id": item.get("section_id"),
        "title": (s.get("title") or "")[:60],
        "role": s.get("role", "body"),
        "wc": s.get("word_count"),
        "apa_present": apa.get("apa_present"),
        "grammar_severity": grammar.get("severity_overall"),
        "grammar_issue_count": len(gram_issues_full),
        "off_topic_count": len(coh_misfit),
    }
    if detail == "minimal":
        return base

    coh_text = (coh.get("coherence") or "").strip()
    if coh_text:
        split = re.split(r"(?<=[.!?])\s+", coh_text, maxsplit=1)
        base["coherence_summary"] = (split[0] if split else coh_text)[:240]

    if apa_issues:
        base["apa_top_issues"] = apa_issues[:3]
    apa_summary = (apa.get("summary") or "").strip()
    if apa_summary:
        base["apa_summary"] = apa_summary[:240]

    if gram_issues_full:
        base["grammar_top_issues"] = [
            {
                "category": str((it or {}).get("category", ""))[:60],
                "fix": str((it or {}).get("fix", ""))[:120],
            }
            for it in gram_issues_full[:3]
            if isinstance(it, dict)
        ]

    if coh_misfit:
        base["off_topic_top"] = [
            str((m or {}).get("reason", ""))[:160]
            for m in coh_misfit[:2]
            if isinstance(m, dict)
        ]

    if s.get("error"):
        base["section_error"] = str(s["error"])[:120]
    return base


def heuristic_scoring(
    section_results: list[dict[str, Any]],
    max_pts: float | None,
    integrity: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Fallback points when LLM scoring fails — start at full credit, subtract substantively."""
    max_total = float(max_pts) if max_pts else 100.0
    baseline_pct = min(1.0, max(0.5, float(HEURISTIC_BASELINE_PCT)))
    strictness = (GRADING_STRICTNESS or "lenient").strip().lower()

    scaling = {"strict": 1.2, "balanced": 1.0}.get(strictness, 0.45)
    cap_frac = {"strict": 0.32, "balanced": 0.20}.get(strictness, 0.10)

    budget = {
        "content": max_total * 0.35,
        "methods_results": max_total * 0.25,
        "discussion": max_total * 0.15,
        "writing": max_total * 0.10,
        "documentation": max_total * 0.15,
    }

    deductions: dict[str, float] = {k: 0.0 for k in budget}
    details: dict[str, list[str]] = {k: [] for k in budget}

    def role_to_family(role: str) -> str:
        if role in ("introduction", "literature_review", "abstract"):
            return "content"
        if role in ("methods", "analysis", "results"):
            return "methods_results"
        if role in ("discussion", "limitations", "implications", "future_research", "conclusion"):
            return "discussion"
        return "content"

    graded_sections = 0
    sections_missing_citations = 0
    sections_high_severity_grammar = 0
    citation_expected_sections = 0

    for item in section_results:
        s = item.get("section", {}) or {}
        role = s.get("role", "body")
        passes = s.get("passes") or {}
        if s.get("error") or not passes:
            continue
        graded_sections += 1
        family = role_to_family(role)

        apa = passes.get("apa") if isinstance(passes.get("apa"), dict) else {}
        grammar = passes.get("grammar") if isinstance(passes.get("grammar"), dict) else {}
        coh = passes.get("coherence") if isinstance(passes.get("coherence"), dict) else {}

        citation_expected = role in (
            "literature_review",
            "results",
            "discussion",
            "limitations",
            "implications",
            "future_research",
        )
        if citation_expected:
            citation_expected_sections += 1
            if apa.get("apa_present") is False:
                sections_missing_citations += 1

        sev = str(grammar.get("severity_overall") or "").lower()
        if sev == "high":
            sections_high_severity_grammar += 1

        misfits = coh.get("off_topic_or_misfit") or []
        apa_issues = apa.get("issues") or []
        gi = grammar.get("issues") or []

        if isinstance(apa_issues, list) and citation_expected:
            deductions["documentation"] += max(0, len(apa_issues) - 3) * 0.06

        sw = {"medium": 0.08, "moderate": 0.08, "high": 0.18}.get(sev, 0.0)
        if isinstance(gi, list) and gi:
            deductions["writing"] += max(0, len(gi) - 4) * sw

        if isinstance(misfits, list) and len(misfits) >= 4:
            deductions[family] += (len(misfits) - 3) * 0.06
            details[family].append(
                f"{item.get('section_id', '?')}: coherence flags ({len(misfits)})"
            )

    if citation_expected_sections >= 4 and sections_missing_citations > 0:
        ratio = sections_missing_citations / citation_expected_sections
        if ratio >= 0.55:
            deductions["documentation"] += budget["documentation"] * 0.12
            details["documentation"].append(
                f"widespread missing citations ({sections_missing_citations}/"
                f"{citation_expected_sections} sections)"
            )

    if graded_sections >= 5 and sections_high_severity_grammar / graded_sections >= 0.38:
        deductions["writing"] += budget["writing"] * 0.15
        details["writing"].append(
            f"grammar severity high across {sections_high_severity_grammar}/"
            f"{graded_sections} graded sections"
        )

    rubric_labels = {
        "content": "Content & Argument (Intro / Lit Review / Abstract)",
        "methods_results": "Methods, Analysis & Results",
        "discussion": "Discussion, Limitations, Implications, Future Research, Conclusion",
        "writing": "Writing Quality (grammar / mechanics)",
        "documentation": "APA 7 Citations & Documentation",
    }

    integ_note = ""
    if isinstance(integrity, dict) and integrity.get("_integrity_available"):
        if integrity.get("recommend_human_review"):
            integ_note = (
                " Integrity screening recommends instructor follow-up regarding "
                "originality / AI assistance (advisory flag only)."
            )

    rubric_scores: list[dict[str, Any]] = []
    total_awarded = 0.0
    for crit, alloc in budget.items():
        raw_d = deductions[crit] * scaling
        capped = min(raw_d, alloc * cap_frac)
        start = alloc * baseline_pct
        awarded = round(max(0.0, min(alloc, start - capped)), 1)
        total_awarded += awarded
        if details[crit]:
            comment = "; ".join(details[crit][:3])
        else:
            pct = int(baseline_pct * 100)
            comment = (
                f"Full credit starting point ({pct}% baseline); "
                "heuristic found no substantive loss pattern here."
            )
        rubric_scores.append(
            {
                "criterion": rubric_labels[crit],
                "points_awarded": awarded,
                "max_for_criterion": round(alloc, 1),
                "comment": comment,
                "evidence_quote": "",
            }
        )

    stu_comments = (
        f"Heuristic grading (LLM scorer unavailable). Starts from {int(baseline_pct * 100)}% "
        f"credit per bucket, subtracting only substantive/systemic deductions (capped at "
        f"~{int(cap_frac * 100)}% of each bucket under strictness '{strictness}').{integ_note}"
    )

    out: dict[str, Any] = {
        "total_points_awarded": round(total_awarded, 1),
        "max_points": round(max_total, 1),
        "rubric_scores": rubric_scores,
        "comments_to_student": stu_comments,
        "_grade_source": "heuristic_local",
        "_graded_section_count": graded_sections,
    }
    return out


def _prompt_scoring(
    *,
    assignment: str,
    rubric: str,
    max_pts: float,
    paper: str,
    section_summaries: list[dict[str, Any]],
    integrity: dict[str, Any] | None,
) -> tuple[str, str]:
    system = (
        "You assign rubric scores using the rubric and max points provided. "
        "Start each criterion at FULL points; subtract only for evidence-based issues. Respect every criterion\'s own maximum and rating bands. Use proportional partial-credit deductions relative to that criterion\'s maximum; never remove a whole criterion for a minor issue. Require a specific submission-grounded rationale for every deduction. Treat the assignment and rubric as authoritative: if they say textbook concepts may be named without a full reference list, do not deduct for missing textbook citations; only evaluate APA citations for outside sources when the assignment requires them. Do not require particular enrichment terms or vignette details unless the rubric names them. Be generous with good-faith attempts: award full or near-full credit when the core response meets the criterion, treat minor omissions and polish issues as small proportional deductions, and reserve substantial deductions for missing, incorrect, or fundamentally unsupported work. "
        "Output STRICT JSON only — begin with { and end with }. For literature reviews, explicitly flag missing in-text citations only where a source-based claim lacks a citation; do not penalize ordinary transitions or the writer's own synthesis."
    )
    user = ""
    if assignment.strip():
        user += f"ASSIGNMENT:\n{assignment.strip()}\n\n"
    if rubric.strip():
        user += f"RUBRIC:\n{rubric.strip()}\n\n"
    user += f"MAX POINTS: {max_pts}\n\n"
    if integrity and integrity.get("_integrity_available"):
        user += "INTEGRITY SCREENING (ADVISORY):\n"
        user += json.dumps(integrity, ensure_ascii=False)[:8000]
        user += "\n\n"
    paper_text = (paper or "").strip()
    if paper_text:
        wc = len(paper_text.split())
        user += f"STUDENT SUBMISSION ({wc} words):\n{paper_text[:60000]}\n\n"
    user += "SECTION-LEVEL EVIDENCE (JSON):\n"
    user += json.dumps(section_summaries, ensure_ascii=False)[:80000]
    user += """

Return STRICT JSON ONLY:
{
  "total_points_awarded": 0,
  "max_points": 0,
  "rubric_scores": [
    {"criterion": "", "points_awarded": 0, "max_for_criterion": 0, "comment": "", "evidence_quote": ""}
  ],
  "comments_to_student": "",
  "necessary_revisions_for_final": [],
  "other_revisions_to_strengthen": [],
  "instructor_inline_comments": []
}
"""
    return system, user


def _normalize_scoring(scoring: dict[str, Any], max_pts: float) -> dict[str, Any] | None:
    if scoring.get("total_points_awarded") is None:
        return None
    if scoring.get("max_points") in (None, "", 0):
        scoring["max_points"] = max_pts
    rubric_scores = scoring.get("rubric_scores")
    if not isinstance(rubric_scores, list):
        return None
    for row in rubric_scores:
        if isinstance(row, dict) and "evidence_quote" not in row:
            row["evidence_quote"] = ""
    if not scoring.get("_grade_source"):
        scoring["_grade_source"] = "llm"
    return scoring


async def score_rubric(
    *,
    section_results: list[dict[str, Any]],
    assignment: str,
    rubric: str,
    max_pts: float,
    paper: str = "",
    integrity: dict[str, Any] | None = None,
    settings: Settings | None = None,
    chat_fn: ChatFn | None = None,
) -> dict[str, Any]:
    """Run LLM rubric scoring; fail closed if the model is unavailable."""
    cfg = settings or get_settings()
    llm = chat_fn or chat_json
    compact = [compact_section_evidence(it, "compact") for it in section_results]

    try:
        sys_msg, user_msg = _prompt_scoring(
            assignment=assignment,
            rubric=rubric,
            max_pts=max_pts,
            paper=paper,
            section_summaries=compact,
            integrity=integrity,
        )
        raw = await llm(
            messages=[
                {"role": "system", "content": sys_msg},
                {"role": "user", "content": user_msg},
            ],
            settings=cfg,
        )
        if isinstance(raw, dict):
            normalized = _normalize_scoring(raw, max_pts)
            if normalized:
                return normalized
        raise RuntimeError(
            f"LLM rubric scoring returned unusable response (type={type(raw).__name__})"
        )
    except Exception as exc:
        logger.error("LLM rubric scoring failed closed (%s: %s)", type(exc).__name__, exc)
        raise RuntimeError(f"rubric scorer unavailable: {exc}") from exc
