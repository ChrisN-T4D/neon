import asyncio

from fastapi import APIRouter, HTTPException

from grader_engine.config import get_settings
from grader_engine.engine import grade_submission
from grader_engine.models import GradeRequest, GradeResponse

router = APIRouter()


@router.post("/v1/grade", response_model=GradeResponse)
def grade(req: GradeRequest) -> GradeResponse:
    try:
        result = asyncio.run(grade_submission(req, get_settings()))
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except RuntimeError as exc:
        detail = str(exc)
        if "429" in detail or "Too Many Requests" in detail:
            raise HTTPException(
                status_code=429,
                detail=detail,
                headers={"Retry-After": "30", "Cache-Control": "no-store"},
            ) from exc
        raise HTTPException(status_code=503, detail=detail) from exc
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc

    return GradeResponse(
        pipeline=result.get("pipeline", "grader-engine"),
        rubric_scoring=result.get("rubric_scoring") or {},
        integrity_review=result.get("integrity_review") or {},
        sections=result.get("sections") or [],
        final_evaluation=result.get("final_evaluation") or {},
    )
