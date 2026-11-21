from typing import Any

from pydantic import BaseModel, Field


class GradeRequest(BaseModel):
    assignment: str
    rubric: str
    max_points: float
    filename: str
    paper_text: str | None = None
    paper_base64: str | None = None
    canvas_id: int | None = None
    submission_kind: str | None = None


class GradeResponse(BaseModel):
    """Stub response shape; filled in by Task 6 engine."""

    pipeline: str = "grader-engine"
    rubric_scoring: dict[str, Any] = Field(default_factory=dict)
    integrity_review: dict[str, Any] = Field(default_factory=dict)
    sections: list[dict[str, Any]] = Field(default_factory=list)
    final_evaluation: dict[str, Any] = Field(default_factory=dict)
