"""Section-level LLM passes (APA, grammar, coherence) — mockable via chat_fn."""

from __future__ import annotations

import json
import re
from typing import Any, Awaitable, Callable

from grader_engine.config import Settings, get_settings
from grader_engine.llm import chat_json

ChatFn = Callable[..., Awaitable[dict | str]]

DEFAULT_MAX_WORDS_PER_CHUNK = 1200


def chunk_paper(paper: str, *, max_words: int = DEFAULT_MAX_WORDS_PER_CHUNK) -> list[dict[str, Any]]:
    """Split paper into grading chunks; short papers stay as one section."""
    text = (paper or "").strip()
    if not text:
        return []

    words = text.split()
    if len(words) <= max_words:
        return [
            {
                "section_id": "s1",
                "title": "Full paper",
                "role": "body",
                "text": text,
            }
        ]

    paragraphs = [p.strip() for p in re.split(r"\n\s*\n", text) if p.strip()]
    chunks: list[dict[str, Any]] = []
    buf: list[str] = []
    buf_words = 0
    idx = 0

    for para in paragraphs:
        pw = len(para.split())
        if buf and buf_words + pw > max_words:
            idx += 1
            chunks.append(
                {
                    "section_id": f"s{idx}",
                    "title": f"Section {idx}",
                    "role": "body",
                    "text": "\n\n".join(buf),
                }
            )
            buf = []
            buf_words = 0
        buf.append(para)
        buf_words += pw

    if buf:
        idx += 1
        chunks.append(
            {
                "section_id": f"s{idx}",
                "title": f"Section {idx}",
                "role": "body",
                "text": "\n\n".join(buf),
            }
        )

    return chunks


def _instruction_block(*, assignment: str, rubric: str) -> str:
    parts = []
    if assignment.strip():
        parts.append(f"ASSIGNMENT:\n{assignment.strip()}")
    if rubric.strip():
        parts.append(f"RUBRIC:\n{rubric.strip()}")
    return "\n\n".join(parts)


def _prompt_apa(section: dict[str, Any], instruction_block: str) -> tuple[str, str]:
    system = (
        "You are an APA 7 specialist evaluating a student research paper section. "
        "Output STRICT JSON only — begin with { and end with }."
    )
    user = instruction_block + "\n\n" if instruction_block else ""
    user += f"Section ID: {section['section_id']}\n\n"
    user += f'SECTION TEXT:\n"""\n{section["text"]}\n"""\n\n'
    user += """Evaluate APA-style citation behavior in THIS SECTION ONLY.
List MAJOR APA issues only. Return STRICT JSON:
{"apa_present": true, "summary": "", "issues": [""], "examples": [{"quote": "", "note": ""}]}
"""
    return system, user


def _prompt_grammar(section: dict[str, Any], instruction_block: str) -> tuple[str, str]:
    system = (
        "You are a careful copyeditor. Output STRICT JSON only — begin with { and end with }."
    )
    user = instruction_block + "\n\n" if instruction_block else ""
    user += f'Section {section["section_id"]}:\n"""\n{section["text"]}\n"""\n\n'
    user += """List MAJOR grammar/mechanics issues. Cap at 5 items.
Return STRICT JSON:
{"severity_overall": "low", "issues": [{"example": "", "category": "", "fix": ""}]}
"""
    return system, user


def _prompt_coherence(section: dict[str, Any], instruction_block: str) -> tuple[str, str]:
    system = (
        "You are a writing instructor. Output STRICT JSON only — begin with { and end with }."
    )
    user = instruction_block + "\n\n" if instruction_block else ""
    user += f'Section {section["section_id"]}:\n"""\n{section["text"]}\n"""\n\n'
    user += """Evaluate internal coherence and off-topic content for THIS subsection only.
Return STRICT JSON:
{"coherence": "", "off_topic_or_misfit": [{"quote": "", "reason": ""}], "revision_tasks": [""]}
"""
    return system, user


def _prompt_final(
    instruction_block: str, section_summaries: list[dict[str, Any]]
) -> tuple[str, str]:
    system = (
        "You evaluate whether the paper fulfills the assignment. "
        "Output STRICT JSON only — begin with { and end with }."
    )
    user = instruction_block + "\n\n" if instruction_block else ""
    user += "SECTION RESULTS:\n"
    user += json.dumps(section_summaries, ensure_ascii=False)[:120000]
    user += """

Return STRICT JSON (fulfillment: none|partial|mostly|full):
{"fulfillment": "partial", "rationale": "", "missing_or_weak_elements": [""], "top_priority_revisions": [""]}
"""
    return system, user


async def _call_pass(
    *,
    chat_fn: ChatFn,
    system: str,
    user: str,
    settings: Settings,
) -> dict[str, Any]:
    result = await chat_fn(
        messages=[
            {"role": "system", "content": system},
            {"role": "user", "content": user},
        ],
        settings=settings,
    )
    if isinstance(result, dict):
        return result
    return {"parse_error": True, "raw_text": str(result)[:2000]}


async def run_section_passes(
    *,
    paper: str,
    assignment: str,
    rubric: str,
    settings: Settings | None = None,
    chat_fn: ChatFn | None = None,
) -> list[dict[str, Any]]:
    """Run APA, grammar, and coherence passes for each chunk; returns section_results."""
    cfg = settings or get_settings()
    llm = chat_fn or chat_json
    instruction = _instruction_block(assignment=assignment, rubric=rubric)
    section_results: list[dict[str, Any]] = []

    for section in chunk_paper(paper):
        sec_out: dict[str, Any] = {
            "section_id": section["section_id"],
            "title": section.get("title", ""),
            "role": section.get("role", "body"),
            "word_count": len(section["text"].split()),
            "passes": {},
        }

        try:
            sys_msg, user_msg = _prompt_apa(section, instruction)
            sec_out["passes"]["apa"] = await _call_pass(
                chat_fn=llm, system=sys_msg, user=user_msg, settings=cfg
            )

            sys_msg, user_msg = _prompt_grammar(section, instruction)
            sec_out["passes"]["grammar"] = await _call_pass(
                chat_fn=llm, system=sys_msg, user=user_msg, settings=cfg
            )

            sys_msg, user_msg = _prompt_coherence(section, instruction)
            sec_out["passes"]["coherence"] = await _call_pass(
                chat_fn=llm, system=sys_msg, user=user_msg, settings=cfg
            )
        except Exception as exc:
            sec_out["error"] = str(exc)

        apa_s = sec_out["passes"].get("apa") if isinstance(sec_out["passes"], dict) else {}
        coh_s = sec_out["passes"].get("coherence") if isinstance(sec_out["passes"], dict) else {}
        section_results.append(
            {
                "section_id": section["section_id"],
                "one_line": (
                    (coh_s.get("coherence") if isinstance(coh_s, dict) else None)
                    or (apa_s.get("summary") if isinstance(apa_s, dict) else None)
                    or ""
                ),
                "section": sec_out,
            }
        )

    return section_results


async def run_final_evaluation(
    *,
    assignment: str,
    rubric: str,
    section_results: list[dict[str, Any]],
    settings: Settings | None = None,
    chat_fn: ChatFn | None = None,
) -> dict[str, Any]:
    """Summarize assignment fulfillment from section pass outputs."""
    cfg = settings or get_settings()
    llm = chat_fn or chat_json
    instruction = _instruction_block(assignment=assignment, rubric=rubric)

    summaries = []
    for item in section_results:
        s_obj = item.get("section", {})
        passes = s_obj.get("passes", {}) if isinstance(s_obj, dict) else {}
        summaries.append(
            {
                "section_id": item.get("section_id"),
                "title": s_obj.get("title", ""),
                "role": s_obj.get("role", "body"),
                "coherence_json": passes.get("coherence"),
                "apa_json": passes.get("apa"),
                "grammar_json": passes.get("grammar"),
            }
        )

    try:
        sys_msg, user_msg = _prompt_final(instruction, summaries)
        result = await _call_pass(chat_fn=llm, system=sys_msg, user=user_msg, settings=cfg)
        return result
    except Exception as exc:
        return {"error": str(exc)}
