from __future__ import annotations

from typing import Any

from grader_engine.stylometric import detectors as d

SOURCE_NOTE = (
    "Heuristic phrase/stylometry screen ported from JohnCrickett/ai-writing-detector (MIT). "
    "Advisory only — polished human writing can trigger patterns."
)

STYLOMETRIC_HIGH_SCORE = 55


def likelihood_band(score: int) -> str:
    if score < 35:
        return "none"
    if score < 50:
        return "low"
    if score < 70:
        return "moderate"
    return "high"


def analyze_text(text: str) -> dict[str, Any]:
    """Return stylometric score (0–100) and pattern breakdown for integrity ensemble."""
    paper = (text or "").strip()
    if not paper:
        return {
            "_stylometric_available": False,
            "error": "empty text",
        }

    lower = paper.lower()
    score = 0
    patterns: list[dict[str, Any]] = []

    def add_pattern(
        *,
        category: str,
        distinct: int,
        total_count: int,
        raw_points: int,
        cap: int,
        phrase_summary: str,
    ) -> None:
        nonlocal score
        if distinct <= 0:
            return
        points = min(distinct * raw_points, cap)
        score += points
        patterns.append(
            {
                "category": category,
                "phrase": phrase_summary,
                "count": total_count,
                "score": points,
            }
        )

    ai_vocab = d.distinct_phrase_hits(paper, d.AI_VOCABULARY)
    if ai_vocab:
        total = sum(h.count for h in ai_vocab)
        add_pattern(
            category="AI Vocabulary",
            distinct=len(ai_vocab),
            total_count=total,
            raw_points=5,
            cap=40,
            phrase_summary=f"{len(ai_vocab)} distinct words ({total} occurrences)",
        )

    undue = d.distinct_phrase_hits(paper, d.UNDUE_EMPHASIS)
    if undue:
        total = sum(h.count for h in undue)
        add_pattern(
            category="Undue Emphasis",
            distinct=len(undue),
            total_count=total,
            raw_points=3,
            cap=30,
            phrase_summary=f"{len(undue)} distinct phrases ({total} occurrences)",
        )

    superficial = d.distinct_phrase_hits(paper, d.SUPERFICIAL)
    if superficial:
        total = sum(h.count for h in superficial)
        add_pattern(
            category="Superficial Analysis",
            distinct=len(superficial),
            total_count=total,
            raw_points=4,
            cap=30,
            phrase_summary=f"{len(superficial)} distinct patterns ({total} occurrences)",
        )

    promo = d.distinct_phrase_hits(paper, d.PROMOTIONAL)
    if promo:
        total = sum(h.count for h in promo)
        add_pattern(
            category="Promotional Language",
            distinct=len(promo),
            total_count=total,
            raw_points=3,
            cap=25,
            phrase_summary=f"{len(promo)} distinct phrases ({total} occurrences)",
        )

    vague = d.distinct_phrase_hits(paper, d.VAGUE_ATTRIBUTIONS)
    if vague:
        total = sum(h.count for h in vague)
        add_pattern(
            category="Vague Attributions",
            distinct=len(vague),
            total_count=total,
            raw_points=4,
            cap=30,
            phrase_summary=f"{len(vague)} distinct phrase(s) ({total} occurrences)",
        )

    outline_n = d.detect_outline_conclusions(paper)
    if outline_n:
        add_pattern(
            category="Outline Conclusion Pattern",
            distinct=outline_n,
            total_count=outline_n,
            raw_points=8,
            cap=30,
            phrase_summary=f'{outline_n} instance(s) of "despite-challenges-positive" formula',
        )

    neg_par = d.detect_negative_parallelism(paper)
    if neg_par:
        add_pattern(
            category="Negative Parallelism",
            distinct=neg_par,
            total_count=neg_par,
            raw_points=4,
            cap=25,
            phrase_summary=f"{neg_par} parallel negation/contrast pattern(s)",
        )

    rot = d.detect_rule_of_three(paper)
    if rot:
        add_pattern(
            category="Rule of Three",
            distinct=rot,
            total_count=rot,
            raw_points=5,
            cap=30,
            phrase_summary=f"{rot} rule-of-three list pattern(s)",
        )

    false_r = d.detect_false_ranges(paper)
    if false_r:
        add_pattern(
            category="False Ranges",
            distinct=false_r,
            total_count=false_r,
            raw_points=6,
            cap=30,
            phrase_summary=f'{false_r} rhetorical "from…to" construction(s)',
        )

    fk = d.flesch_kincaid(paper)
    if fk.is_ai_potential:
        score += int(round(fk.score))

    lex = d.lexical_diversity(paper)
    if lex.is_ai_potential:
        score += int(round(lex.score))

    final_score = min(score, 100)
    if score > 0 and final_score < score:
        factor = final_score / score
        for p in patterns:
            p["score"] = int(round(p["score"] * factor))

    categories = {p["category"] for p in patterns}
    top_patterns = sorted(patterns, key=lambda p: p.get("score", 0), reverse=True)[:8]

    return {
        "_stylometric_available": True,
        "score": final_score,
        "likelihood_band": likelihood_band(final_score),
        "distinct_category_count": len(categories),
        "pattern_categories": sorted(categories),
        "patterns": top_patterns,
        "source": SOURCE_NOTE,
        "recommend_review_by_heuristic": (
            final_score >= STYLOMETRIC_HIGH_SCORE and len(categories) >= 2
        ),
    }
