# Runs the grader-engine's own pipeline (same code, same settings, inside its container) and prints one JSON line per step,
# so the workbench can show live stages. Reads the /v1/grade request body from stdin. It wraps the engine's functions to
# report progress; it changes nothing in the engine, and the container is not restarted.
import asyncio, json, sys

from grader_engine import engine, sections
from grader_engine.config import get_settings
from grader_engine.models import GradeRequest


def emit(**kw):
    print(json.dumps(kw, ensure_ascii=False), flush=True)


req = GradeRequest(**json.loads(sys.stdin.read()))
state = {"calls": 0, "of": 0}
PASSES = ["APA", "grammar", "coherence"]

_chunk = sections.chunk_paper
def chunk_paper(paper, **kw):
    out = _chunk(paper, **kw)
    state["of"] = len(out)
    emit(stage="sections", index=0, of=len(out))
    return out
sections.chunk_paper = chunk_paper

_call = sections._call_pass
async def call_pass(**kw):
    i = state["calls"]; state["calls"] += 1
    if i < state["of"] * 3:  # the section passes; later calls are the final evaluation
        emit(stage="sections", index=i // 3 + 1, of=state["of"], **{"pass": PASSES[i % 3]})
    return await _call(**kw)
sections._call_pass = call_pass

_integrity = engine.run_integrity
def run_integrity(**kw):
    emit(stage="integrity")
    return _integrity(**kw)
engine.run_integrity = run_integrity

_final = engine.run_final_evaluation
async def run_final(**kw):
    emit(stage="final")
    return await _final(**kw)
engine.run_final_evaluation = run_final

_score = engine.score_rubric
async def score_rubric(**kw):
    emit(stage="rubric")
    return await _score(**kw)
engine.score_rubric = score_rubric

emit(stage="start")
try:
    result = asyncio.run(engine.grade_submission(req, get_settings()))
    # For the paper overlays: which of the engine's own AI-pattern phrases occur in this paper (the engine only reports counts).
    try:
        from grader_engine.stylometric import detectors as d
        paper = req.paper_text or ""
        groups = {"AI vocabulary": d.AI_VOCABULARY, "Undue emphasis": d.UNDUE_EMPHASIS, "Promotional": d.PROMOTIONAL,
                  "Vague attribution": d.VAGUE_ATTRIBUTIONS, "Superficial analysis": d.SUPERFICIAL}
        result["workbench_marks"] = {"integrity_phrases": [
            {"category": cat, "phrase": h.phrase, "count": h.count}
            for cat, lst in groups.items() for h in d.distinct_phrase_hits(paper, list(lst))][:80]}
    except Exception as exc:
        result["workbench_marks"] = {"integrity_phrases": [], "error": str(exc)[:200]}
    emit(event="result", result=result)
except Exception as exc:  # the workbench shows this; nothing is written on failure
    emit(event="error", message=f"{type(exc).__name__}: {exc}"[:500])
    sys.exit(1)
