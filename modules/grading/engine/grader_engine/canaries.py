from __future__ import annotations

import json
from pathlib import Path
from typing import Any

_catalog_cache: dict[str, list[dict[str, Any]]] = {}


def _norm_canary_haystack(text: str) -> str:
    return " ".join((text or "").casefold().split())


def _needle_hit(haystack_cf: str, needle: str) -> bool:
    normalized = " ".join((needle or "").casefold().split())
    if not normalized:
        return False
    return normalized in haystack_cf


def load_canary_catalog(canary_dir: Path) -> list[dict[str, Any]]:
    """Load all *.json arrays from canary_dir (cached per resolved path)."""
    root = canary_dir.resolve()
    key = str(root)
    cached = _catalog_cache.get(key)
    if cached is not None:
        return cached

    records: list[dict[str, Any]] = []
    if root.is_dir():
        for name in sorted(root.iterdir()):
            if not name.name.lower().endswith(".json"):
                continue
            try:
                data = json.loads(name.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                continue
            if isinstance(data, list):
                rows = data
            elif isinstance(data, dict) and isinstance(data.get("assignments"), list):
                rows = data["assignments"]
            else:
                continue
            for row in rows:
                if isinstance(row, dict):
                    entry = dict(row)
                    entry["_catalog_file"] = name.name
                    records.append(entry)

    _catalog_cache[key] = records
    return records


def resolve_canary_record(
    *,
    catalog: list[dict[str, Any]],
    assignment: str,
    canvas_id: int | None,
) -> tuple[dict[str, Any] | None, str]:
    if not catalog:
        return None, "empty_catalog"

    if canvas_id is not None:
        for row in catalog:
            for key in ("canvas_id", "canvas_assignment_id"):
                try:
                    if int(row.get(key)) == canvas_id:
                        return row, "canvas_id"
                except (TypeError, ValueError):
                    continue

    hay = assignment or ""
    for row in catalog:
        for key in ("canvas_id", "canvas_assignment_id"):
            try:
                record_id = int(row.get(key))
            except (TypeError, ValueError):
                continue
            if str(record_id) in hay:
                return row, "id_in_instructions"

    titled = [
        row
        for row in catalog
        if isinstance(row.get("title"), str) and len(row.get("title") or "") >= 12
    ]
    titled.sort(key=lambda row: len(row.get("title") or ""), reverse=True)
    hay_cf = _norm_canary_haystack(hay)
    for row in titled:
        title = _norm_canary_haystack(str(row.get("title") or ""))
        if title and title in hay_cf:
            return row, "title_match"

    for row in catalog:
        marker = str(row.get("marker") or "").strip()
        if marker and marker in hay:
            return row, "marker_match"

    return None, "no_match"


def run_canary_check(
    *,
    paper: str,
    assignment: str,
    canvas_id: int | None,
    canary_dir: Path,
) -> dict[str, Any]:
    """Match submission against planted / engagement canaries. Soft flags only."""
    catalog = load_canary_catalog(canary_dir)
    record, how = resolve_canary_record(
        catalog=catalog,
        assignment=assignment,
        canvas_id=canvas_id,
    )
    if not record:
        return {
            "_canary_available": False,
            "matched": False,
            "match_reason": how,
            "summary": (
                "No canary catalog entry matched this assignment "
                "(pass canvas_id in JSON or include assignment id/title in instructions)."
            ),
        }

    mode = (record.get("match_mode") or "plant").strip().lower()
    hay = _norm_canary_haystack(paper or "")
    hits: list[dict[str, Any]] = []
    misses: list[dict[str, Any]] = []

    if mode == "engagement":
        for canary in record.get("canaries") or []:
            if not isinstance(canary, dict):
                continue
            needles = canary.get("needles") or []
            matched_needles = [needle for needle in needles if _needle_hit(hay, str(needle))]
            row = {
                "id": canary.get("id"),
                "label": canary.get("label"),
                "matched_needles": matched_needles,
            }
            if matched_needles:
                hits.append(row)
            else:
                misses.append(row)
        soft = len(hits) == 0
        summary = (
            f"Engagement canaries: {len(hits)}/{len(hits) + len(misses)} detail groups mentioned."
        )
        if soft:
            summary += (
                " Soft flag: none of the vignette canaries appear — "
                "read closely for generic AI prose."
            )
        else:
            summary += " At least one vignette detail present (engagement signal)."
        return {
            "_canary_available": True,
            "matched": True,
            "match_reason": how,
            "match_mode": mode,
            "course": record.get("course"),
            "week": record.get("week"),
            "canvas_id": record.get("canvas_id") or record.get("canvas_assignment_id"),
            "title": record.get("title"),
            "marker": record.get("marker"),
            "hits": hits,
            "misses": misses,
            "soft_flag": soft,
            "soft_flag_reason": (
                "Zero vignette canary details found in submission." if soft else ""
            ),
            "summary": summary,
            "policy": record.get("policy") or "soft_flag_if_zero_hits; never auto-zero",
        }

    needles: list[str] = []
    for key in ("phrase", "phrase_alt", "cite", "finding"):
        value = record.get(key)
        if value:
            needles.append(str(value))
    for needle in record.get("needles") or []:
        if needle:
            needles.append(str(needle))

    seen: set[str] = set()
    unique_needles: list[str] = []
    for needle in needles:
        key = needle.casefold()
        if key not in seen:
            seen.add(key)
            unique_needles.append(needle)

    for needle in unique_needles:
        if _needle_hit(hay, needle):
            hits.append({"needle": needle})
        else:
            misses.append({"needle": needle})

    soft = len(hits) > 0
    summary = f"Plant canaries: {len(hits)}/{len(unique_needles)} needles found in submission."
    if soft:
        summary += (
            " Soft flag: planted phrase/cite detected — run process check "
            "(never auto-zero on canary alone)."
        )
    return {
        "_canary_available": True,
        "matched": True,
        "match_reason": how,
        "match_mode": "plant",
        "course": record.get("course"),
        "week": record.get("week"),
        "canvas_id": record.get("canvas_id") or record.get("canvas_assignment_id"),
        "title": record.get("title"),
        "marker": record.get("marker"),
        "hits": hits,
        "misses": misses,
        "soft_flag": soft,
        "soft_flag_reason": (
            "Planted canary phrase/cite found in submission." if soft else ""
        ),
        "summary": summary,
        "policy": record.get("policy") or "soft_flag_on_hit; never auto-zero",
    }
